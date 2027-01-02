/**
 * THE PANEL'S ACCOUNT ROW, RENDERED FROM A VIEW (owner's decision, 2026-11-24): ONE BUTTON, TWO RESTING
 * STATES, AND NO SENTENCE BESIDE THEM.
 *
 * WHAT THIS FILE PINS, one part at a time: no state words, no dot, no door, no second press, no tooltip carrying the account id.
 *
 * AND THE CLAIM THE WHOLE CHANGE RESTS ON IS ONE TEST HERE (`the two enables are the same row`): a machine with
 * no account and a machine whose link died draw THE SAME BYTES apart from the route the form posts to. Pressing
 * either does whatever that machine needs, and a person cannot tell which - which is the point.
 *
 * THIS IS THE UNIT HALF of `tests/loombot_account_panel_test.ts`, which drives the same row over HTTP against a
 * real server and a real credential on disk. THE MEASUREMENTS - 390x844, a real Chrome, four pictures - are
 * `test/browser-test/remote_row_shots.ts`, because a claim about a page is only tested when it is LOOKED at.
 */
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import {
  ACCOUNT_SLOT,
  accountBlock,
  accountLine,
  type AccountView,
  DISABLE_LABEL,
  ENABLE_LABEL,
  ENABLING_LABEL,
  FAILED_LINE,
  PRESS_UNBIND,
  ROW_LABEL,
  SIGNED_OUT,
  UNSIGNED_LINE,
} from "../shared/account_line.ts";
import { DEFAULT_ACCOUNT_ORIGIN } from "../loombot/account.ts";
import { servedPage } from "../loombot/page_assets.ts";
import { SHEET_TEXT } from "../shared/sheet_text.ts";
import { GEAR_MARK, PHONE_MARK, PLUS_MARK } from "../shared/row_icons.ts";
import { minified } from "./css_rules.ts";

/** The phone's DRAWING, without the attributes a row wraps it in: what the machine's row and a phone's row share. */
const PHONE_PATHS = PHONE_MARK.replace(/^<svg[^>]*>/, "").replace(/<\/svg>$/, "");

/** The account the service mints today: `u_` and 16 hex (`account` `db.ts` `newUserId`). */
const ACCOUNT = "u_2effbade1a2b3c4d";
/** A link that is up, which is what `working` means. */
const UP = { state: "connected" as const, since: 1 };
/** A link that is trying: bound, and a phone cannot open it yet. */
const TRYING = { state: "reconnecting" as const, since: 1 };

/** THE TWO ENABLE STATES, as the pair the whole change is about. */
const ENABLE_SIGNED_OUT: AccountView = { signedIn: false, relayOn: false };
const ENABLE_SIGNED_IN: AccountView = { signedIn: true, account: ACCOUNT, relayOn: false };

Deno.test("account row: not working is ONE row, and its words name the facility", () => {
  const html = accountBlock(ENABLE_SIGNED_OUT);
  // THE ROW NAMES THE FACILITY IN EVERY STATE (owner, 2026-11-27); the state is the icon's ink.
  assertStringIncludes(html, '<span class="acctlabel">' + ROW_LABEL + "</span>");
  assertStringIncludes(html, 'data-state="enable"');
  // THE PHONE IS GREY, and grey is the theme's own token rather than a colour written here: the ink reinforces
  // the words and must move with the theme.
  assertStringIncludes(html, "color:var(--dim)");
  assert(
    !html.includes("color:var(--ok)"),
    "a machine that is not working drew the working ink: " + html,
  );
  // ONE PRESS, AND IT IS A POST: a form, one button, and no address that leaves anything behind.
  assertEquals(html.split("<form").length - 1, 1, "one press: " + html);
  assertEquals(html.split("<button").length - 1, 1, "one button: " + html);
  assertEquals(html.split("<a ").length - 1, 0, "and no door beside it: " + html);
});

Deno.test("account row: the button carries no line height of its own, in any state", () => {
  // `#panel .open` sets the drawer rows' one line; an inline `line-height:inherit` took the body's 1.5 and made
  // this row 39px against Settings' 37.6 (6010ac7b fixed it, the merge 8408af1a brought it back).
  for (
    const view of [ENABLE_SIGNED_OUT, ENABLE_SIGNED_IN, { ...ENABLE_SIGNED_IN, relayLink: UP }]
  ) {
    const html = accountLine(view);
    assert(!/line-height/.test(html), "the row sets a line height inline: " + html);
  }
  assertStringIncludes(minified(SHEET_TEXT.panel), "line-height:var(--lh-label)");
});

Deno.test("account row: the two enables are the same row, and only the server knows which", () => {
  // **THE CLAIM THIS CHANGE IS** (2026-11-24): a person pressing `Enable remote access` gets whatever their
  // machine needs - an account, or a redial - and never learns which. If the two rows differed by a word, a
  // colour or a sentence, they WOULD learn: so the only difference allowed is the address the form posts to,
  // which is invisible, and the token the script reads.
  const shape = (html: string) =>
    html
      .replace(/action="\/apis\/account\/[a-z]+"/, 'action="(the route)"')
      .replace(/data-press="[a-z]+"/, 'data-press="(the script&apos;s)"')
      // THE ONE SENTENCE IS HELD OUT (removed, not masked), and it is the ONLY thing held out: the PRESS is what
      // this test is about, and it must still be one row for both states. Which state carries the sentence is
      // asserted below.
      .replace(/<p id="acctwhy" class="acctwhy">[^<]*<\/p>/, "");
  assertEquals(
    shape(accountBlock(ENABLE_SIGNED_OUT)),
    shape(accountBlock(ENABLE_SIGNED_IN)),
    "the two enable states are not the same row",
  );
  // **AND THE ONE SENTENCE IS THE UNSIGNED MACHINE'S ALONE** (the owner, 2026-11-26). `Enable remote access` is a
  // press whose REASON is nowhere on the screen for somebody with no account, so that machine - and only that one -
  // is told what a phone has to do with it. A signed-in machine is repairing a link it already understands, and a
  // sentence explaining the row under it is the shape the owner struck from every other row of this page.
  // IT IS ONE SENTENCE AND NOT A PARAGRAPH, which is what the width of this change is: one line, one state.
  assertStringIncludes(
    accountBlock(ENABLE_SIGNED_OUT),
    '<p id="acctwhy" class="acctwhy">' + UNSIGNED_LINE + "</p>",
  );
  assertEquals(UNSIGNED_LINE, "Use loom from your phone.");
  assert(
    !accountBlock(ENABLE_SIGNED_IN).includes("acctwhy"),
    "a signed-in machine was told why the row exists: " + accountBlock(ENABLE_SIGNED_IN),
  );
  assert(
    !accountBlock({ signedIn: true, relayOn: true }).includes("acctwhy"),
    "the working row carries a sentence",
  );
  // AND THE ROUTE IS THE ONE THAT CAN ANSWER THAT STATE, which is the whole reason there are two: a bound
  // machine answers `/apis/account/bind` with a 303 and nothing else (a second code would redeem a second device
  // row for one machine), so the redial cannot go through it.
  assertStringIncludes(accountBlock(ENABLE_SIGNED_OUT), 'action="/apis/account/bind"');
  assertStringIncludes(accountBlock(ENABLE_SIGNED_OUT), 'data-press="bind"');
  assertStringIncludes(accountBlock(ENABLE_SIGNED_IN), 'action="/apis/account/relay"');
  assertStringIncludes(accountBlock(ENABLE_SIGNED_IN), 'data-press="dial"');
  // A MACHINE THAT IS NOT SIGNED IN NEVER OFFERS TO TURN ANYTHING OFF, whatever its box says: the link can
  // outlive a sign-out for a moment, and "Disable remote access" on a machine with no account is nonsense.
  for (const relayOn of [false, true]) {
    for (const relayLink of [undefined, UP, TRYING]) {
      const html = accountBlock({ signedIn: false, relayOn, relayLink });
      assertStringIncludes(html, 'action="/apis/account/bind"');
      assert(!html.includes("unbind"), "nothing to disable: " + html);
    }
  }
});

Deno.test("account row: a bound machine loombot will not dial is offered the bind, never a dial", () => {
  // `relayLink.why` is the refusal `loombot/relay.ts` gives when `relay.url` names another port's id: a dial
  // re-reads the same section and is refused again, so the row offers the press that writes this server's address.
  const why =
    "not dialling - relay.url names device aaaa but this key on port 1 belongs to device bbbb";
  const stuck = accountLine({
    ...ENABLE_SIGNED_IN,
    relayLink: { state: "off", since: 1, why },
  });
  assertStringIncludes(stuck, 'action="/apis/account/bind"');
  assertStringIncludes(stuck, 'data-press="bind"');
  assertStringIncludes(stuck, 'data-state="enable"');
  assertStringIncludes(stuck, "color:var(--dim)");
  assert(!stuck.includes('data-press="dial"'), "a refused machine is offered a dial: " + stuck);
  // AND ONLY THE REFUSAL MOVES THE PRESS: a bound machine whose link is merely off still dials.
  assertStringIncludes(
    accountLine({ ...ENABLE_SIGNED_IN, relayLink: { state: "off", since: 1 } }),
    'data-press="dial"',
  );
});

Deno.test("account row: working means the phone can open it NOW, not bound and not a socket", () => {
  // **THE ONE JUDGEMENT IN THE ROW**, and it was derived as `signedIn` once (2026-11-24), which is how a machine
  // with a binding and no link came to offer `Disable remote access`. The cases below are the things a caller can
  // mean, and only the live link is working.
  const of = (view: AccountView) => accountBlock(view);
  // ① bound, and the box says no link: NOT working.
  assertStringIncludes(of({ signedIn: true, relayOn: false }), 'data-state="enable"');
  // ② bound, the box says on, and the link is trying: NOT working - a socket exists and a phone cannot open it.
  assertStringIncludes(
    of({ signedIn: true, relayOn: true, relayLink: TRYING }),
    'data-state="enable"',
  );
  // ③ bound, the box says on, and the link is off: NOT working.
  assertStringIncludes(
    of({ signedIn: true, relayOn: true, relayLink: { state: "off", since: 1 } }),
    'data-state="enable"',
  );
  // ④ signed OUT with a box that still thinks it is connected (the moment after an unbind): NOT working. This is
  // the case that makes `signedIn` alone the wrong test in both directions.
  assertStringIncludes(
    of({ signedIn: false, relayOn: true, relayLink: UP }),
    'data-state="enable"',
  );
  // ⑤ the link is LIVE, with no link object to ask (a caller that predates the field): WORKING, because the box's
  // own answer is then the link.
  assertStringIncludes(of({ signedIn: true, relayOn: true }), 'data-state="working"');
  // ⑥ and the same answer when the link says so.
  const up = of({ signedIn: true, relayOn: true, relayLink: UP });
  assertStringIncludes(up, 'data-state="working"');
  assertStringIncludes(up, '<span class="acctlabel">' + ROW_LABEL + "</span>");
  assertStringIncludes(up, "color:var(--ok)");
  assertStringIncludes(up, 'action="/apis/account/unbind"');
  // **AND IT SAYS WHAT THE SCRIPT MUST ASK BEFORE IT SENDS ANYTHING** (the owner, 2026-11-28: 加上确认).
  // `unbind` is the token `client/panel.js` `acctPress` answers by putting the page's own card up, and the card's
  // action is what submits THIS form. A token the script does not know is a plain POST - which is what this press
  // was until the row carried one - so on this side of the seam the string is the whole of the change.
  assertStringIncludes(up, 'data-press="' + PRESS_UNBIND + '"');
  // AND THE PRESS IS STILL A SUBMIT INSIDE THE FORM: the confirm is ADDED in front of the POST, never in place of
  // it, so a page whose script never runs turns remote access off exactly as it always did. Both halves are read
  // off the same bytes, and the ordering is the claim - a button outside its form submits nothing.
  assertStringIncludes(up, '<button id="acctbtn" class="open acctbtn" type="submit"');
  assert(
    up.indexOf('<form id="acctline"') < up.indexOf("<button") &&
      up.indexOf("</form>") > up.indexOf("<button"),
    "the press is inside the form, so a script-less load posts it: " + up,
  );
});

Deno.test("account row: the only prose is the label, a failed press's line, and the unsigned machine's sentence", () => {
  const views: readonly AccountView[] = [
    SIGNED_OUT,
    ENABLE_SIGNED_IN,
    { signedIn: true, account: ACCOUNT, relayOn: true, relayLink: TRYING },
    { signedIn: true, account: ACCOUNT, relayOn: true, relayLink: UP },
  ];
  for (const view of views) {
    const html = accountBlock(view);
    assert(!html.includes(ACCOUNT), "an opaque account id is not on the row: " + html);
    const state = html.includes('data-state="working"') ? "working" : "enable";
    const unsigned = html.includes('id="acctwhy"');
    assertEquals(html.split("<p ").length - 1, state === "working" ? 0 : unsigned ? 2 : 1, html);
  }
});

Deno.test("account row: a failed press has ONE line, and it is already in the document", () => {
  const html = accountBlock(ENABLE_SIGNED_IN);
  assertEquals(html.split(FAILED_LINE).length - 1, 1, "said once: " + html);
  // IT IS HIDDEN IN THE BYTES, not absent: the script unhides it, so the sentence a person reads is in the
  // document before the press that needs it and no script writes prose into a page.
  assert(
    /<p id="accterr"[^>]*hidden/.test(html),
    "the line a failed press leaves is not hidden until it is needed: " + html,
  );
  // AND THE WORKING ROW HAS NO FAILURE LINE AT ALL: there is nothing to have failed at.
  assert(!accountBlock({ signedIn: true, relayOn: true }).includes("accterr"));
});

Deno.test("account row: a phone is offered no press on the machine, and gets its own way out", () => {
  // **THE PHONE'S OWN ARGUMENT IS IN `accountBlock`** (2026-10-16): a phone holds neither credential that could
  // authorise a press on the machine, so no `#acctline` form, no `#acctbtn` and no Enable/Disable word is drawn for
  // one - in any state, signed in or not.
  for (
    const view of [
      ENABLE_SIGNED_OUT,
      ENABLE_SIGNED_IN,
      { signedIn: true, relayOn: true },
    ] as AccountView[]
  ) {
    const phone = accountBlock(view, true);
    for (const gone of ["acctline", "acctbtn", ENABLE_LABEL, DISABLE_LABEL]) {
      assertEquals(phone.includes(gone), false, "a phone was drawn " + JSON.stringify(gone));
    }
    // **AND THE ONE PRESS IT DOES GET IS THE SERVERS PAGE ON ITS OWN ORIGIN** (the owner, 2026-11-27, correcting the
    // day before: pressing it "opens a new session page, not the account page"). `/` and NOT `<account origin>/account`:
    // measured the same day, `https://relay.loombot.ai/` answers 200 with `<title>Your servers - loom</title>` and
    // `<html class="acct">` - the servers page, on the very origin this document is served from, so the account cookie
    // rides with no CORS and the home-screen app stays inside one origin. The row is told NO origin at all now, which
    // is the assertion: a root-relative href is the only one a document cannot be wrong about.
    assertStringIncludes(phone, 'id="acctgo"');
    assertStringIncludes(phone, 'href="/"');
    assertEquals(
      phone.includes("loombot.ai"),
      false,
      "the phone's row still names an origin instead of its own: " + phone,
    );
    // **NO MARK LEADS IT** (the owner, 2026-11-27, twice: the dot broke the column, and it read GREY while he was
    // using the machine). Nothing is left that could paint a state, so this row cannot state one at all.
    for (const gone of ["acctdot", 'role="img"', "aria-label", "online", "offline"]) {
      assertEquals(
        phone.includes(gone),
        false,
        "the phone's row was drawn " + JSON.stringify(gone),
      );
    }
    // **AND IT RESERVES NO LEADING CELL** (the owner, 2026-11-27, from his own screenshot: the address started further
    // right than the `Settings` under it, because the slot the dot sat in was still there). It is still the same `.open`
    // as every other row of the drawer - that is the shape, and the shape is what lines three rows up - but the CELL
    // goes with the dot: a reserved cell only earns its width on a row that LEADS with something, and this one leads
    // with nothing. The drawer it is drawn in reserves none either (`#panel:has(.acctgo)`, asserted below).
    assertStringIncludes(phone, 'class="open acctgo"');
    assertEquals(
      phone.includes("rowglyph"),
      false,
      "the phone's row still reserves the leading cell its dot sat in: " + phone,
    );
    // THE WORD IS THE FALLBACK AND IT IS ALWAYS IN THE MARKUP: the address arrives at run time (`client/panel.js`
    // asks the account service for `account_email`), so a row that never gets an answer still reads as a row.
    // **THE ROW LEADS WITH THE PHONE, AND THE WORD FOLLOWS IT** (the owner, 2026-12-02): every boxed row of the drawer
    // leads with a mark in the same place, so this one's is the same drawing the machine's row carries - and the word
    // a phone reads before an address arrives is still `account`, one text node after it.
    assertStringIncludes(phone, 'id="acctmail" class="rowtext acctmail"><svg class="rowicon"');
    assertStringIncludes(phone, ">account</span>");
    // AND NO HOLE SHIPS AT ALL: the edge cannot fill one - it holds no session.
    assertEquals(phone.includes("{{"), false, "the phone's row still carries a slot");
  }
});

Deno.test("account row: the phone's row carries the MACHINE'S answer, and escapes it", () => {
  // **THE ADDRESS IS A FACT OF THE MACHINE NOW** (2026-11-27): the credential a machine binds with carries it
  // (`loombot/account.ts` `AccountFile.accountEmail`), so the document THIS MACHINE serves has it in the cell
  // before any script runs - no request, no cookie, and nothing to wait for. The edge's own document cannot,
  // and the word is what it keeps writing.
  const mine = accountBlock({ signedIn: true, relayOn: true, email: "owner@example.test" }, true);
  assertStringIncludes(mine, 'id="acctmail" class="rowtext acctmail"><svg class="rowicon"');
  assertStringIncludes(mine, ">owner@example.test</span>");
  // AND A CREDENTIAL THAT NAMES NO ADDRESS DRAWS EXACTLY WHAT IT DREW BEFORE THE FIELD EXISTED, byte for byte -
  // which is what keeps the edge's committed document from moving with this change.
  const none = accountBlock({ signedIn: true, relayOn: true }, true);
  assertStringIncludes(none, 'id="acctmail" class="rowtext acctmail"><svg class="rowicon"');
  assertStringIncludes(none, ">account</span>");
  assertEquals(
    accountBlock({ signedIn: true, relayOn: true, email: "" }, true),
    none,
    "an empty address drew a different row from no address",
  );
  // **ESCAPED RATHER THAN TRUSTED**: until today this file wrote no value it had not written itself, and the
  // cell was filled in the browser with `textContent`. The text can now be an address a service answered, so
  // the five characters that turn a value into markup are escaped here - the rule the href above already
  // follows, for the same reason.
  const hostile = accountBlock(
    { signedIn: true, relayOn: true, email: 'a"b<c>d&e@x.test' },
    true,
  );
  assertStringIncludes(hostile, "a&quot;b&lt;c&gt;d&amp;e@x.test");
  assertEquals(hostile.includes("<c>"), false, "an address was written into the markup as markup");
  // **AND THE LOCAL ROW WEARS IT NOW** (owner, 2026-01-01): the same address the phone's row says is the LOCAL
  // row's LABEL while this machine is signed in, so the desktop row and the phone row say the same thing.
  // Inside the label's own span, escaped like the phone's - and the facility LEADS the accessible name and the
  // `title`, with the visible word inside them (WCAG 2.5.3, Label in Name).
  const local = accountBlock({ signedIn: true, relayOn: true, email: "owner@example.test" });
  assertStringIncludes(local, '<span class="acctlabel">owner@example.test</span>');
  assertStringIncludes(
    local,
    'aria-label="' + ROW_LABEL + " — owner@example.test" + '"',
  );
  assertStringIncludes(local, 'title="' + ROW_LABEL + " — owner@example.test" + '"');
});

Deno.test("account row: the build's hole stays a hole", () => {
  assertEquals(
    accountBlock(ACCOUNT_SLOT),
    ACCOUNT_SLOT,
    "the build writes the slot through untouched",
  );
  // AND THE SLOT IS WHAT A BUILT DOCUMENT CARRIES: the daemon fills it per request, so a document built at build
  // time says nothing about an account - which is why the state cannot be baked into the sketch.
  assert(ACCOUNT_SLOT.includes("account"));
});

Deno.test("account row: the row is drawn in the RELEASE half of the page, not only in a dev build", () => {
  // `servedPage`'s `closeable` picks which of the two built scripts a document names: TRUE is a checkout's dev
  // half and FALSE is the release an installed bundle serves. The row is PRODUCT and must be in both.
  const halves = (closeable: boolean) =>
    servedPage({
      rows: [],
      provider: null,
      closeable,
      account: { signedIn: true, account: ACCOUNT, relayOn: true, relayLink: UP },
      accountOrigin: DEFAULT_ACCOUNT_ORIGIN,
    });
  for (const [half, html] of [["release", halves(false)], ["dev", halves(true)]] as const) {
    assertStringIncludes(
      html,
      '<span class="acctlabel">' + ROW_LABEL + "</span>",
      "the " + half + " document carries no row",
    );
    assertStringIncludes(html, 'id="acctline"', "the " + half + " document's row has no id");
  }
  // AND THE ROW IS INSIDE THE DRAWER'S OWN SLOT, which is where the first row of the sidebar is.
  assertStringIncludes(halves(false), 'id="account"');
});

Deno.test("drawer rows: every boxed row leads with a mark, and the three are drawn the same way", () => {
  // **THE OWNER'S SECOND ITEM ON THIS COLUMN** (2026-12-02): one row had a mark in front of its words and two had
  // nothing, so the drawer read as one row that had something and two that did not. The three marks are ONE drawing
  // each, in ONE box, with ONE stroke - and each is `aria-hidden`, because the row's own word already says what the
  // row is and a mark that repeated it would make a screen reader say it twice.
  const marks = [PHONE_MARK, GEAR_MARK, PLUS_MARK];
  for (const mark of marks) {
    assertStringIncludes(mark, '<svg class="rowicon"');
    assertStringIncludes(mark, 'viewBox="0 0 24 24"');
    assertStringIncludes(mark, 'aria-hidden="true"');
    assertStringIncludes(mark, 'stroke="currentColor"');
    assertStringIncludes(mark, 'stroke-width="1.8"');
    assertStringIncludes(mark, 'fill="none"');
  }
  // ONE STROKE WEIGHT AND ONE BOX, not three: the attributes are compared as a set, so a mark that came back with a
  // second weight or a second viewBox fails here rather than in a screenshot nobody takes.
  const attrs = marks.map((m) => m.replace(/^<svg[^>]*>/, "").replace(/<\/svg>$/, ""));
  assertEquals(new Set(attrs.map((a) => a.length > 0)).size, 1, "a mark is an empty drawing");
  const heads = marks.map((m) => m.slice(0, m.indexOf(">")));
  assertEquals(new Set(heads).size, 1, "the three marks do not share one set of attributes");
  // AND EACH ROW DRAWS ITS OWN: the gear on Settings, the plus on new session, the phone on both account rows.
  const page = servedPage({
    rows: [],
    provider: null,
    closeable: false,
    account: { signedIn: true, relayOn: true },
    accountOrigin: DEFAULT_ACCOUNT_ORIGIN,
  });
  assertStringIncludes(page, GEAR_MARK);
  assertStringIncludes(page, PLUS_MARK);
  // THE MACHINE'S ROW draws the phone through its own span (the state's ink is on that span), so the DRAWING is what
  // is asserted there - the same paths, in the same box.
  assertStringIncludes(accountBlock(ENABLE_SIGNED_OUT), PHONE_PATHS);
  assertStringIncludes(accountBlock({ signedIn: true, relayOn: true }, true), PHONE_MARK);
  // AND THE SHEET SIZES THEM ALL BY ONE RULE: 1em square, the text's own size, and one step clear of the word.
  assertStringIncludes(
    minified(SHEET_TEXT.panel),
    "#panel.open.rowicon{flex:none;display:block;width:1em;height:1em;",
  );
});

Deno.test("account row: the label, the words a press says in flight, and the line it leaves", () => {
  // ONE COPY EACH, exported, because the SCRIPT writes the third and a test that spelled it again would pass
  // while the two disagreed.
  // **THE ROW'S WORDS ARE THE ACCOUNT WHEN IT IS KNOWN, THE FACILITY OTHERWISE** (owner, 2026-01-01): the phone's
  // row already said the address, and the local row now says the same thing. `ROW_LABEL` is therefore what an
  // UNSIGNED machine - or a signed-in one that knows no address - reads, and ALWAYS what the button is called to
  // a screen reader and on hover. The verbs live where a press acts: `enable` on the row's own state, `disable`
  // in the card.
  assertEquals(ROW_LABEL, "Remote access");
  assertEquals(ENABLE_LABEL, "Enable remote access");
  // THE VERB THAT TURNS IT OFF LIVES IN THE CONFIRMATION CARD, so `DISABLE_LABEL` is the CARD'S action.
  assertEquals(DISABLE_LABEL, "disable");
  assertEquals(ENABLING_LABEL, "Enabling…");
  // THE LABEL IS ITS OWN SPAN, and that is the script's contract: it swaps the words and leaves the phone where
  // it is (`client/panel.js` `acctLabel`), so the icon cannot be lost to a `textContent = ""`.
  assertStringIncludes(accountBlock(ENABLE_SIGNED_OUT), '<span class="acctlabel">');
  // A SIGNED-IN MACHINE THAT KNOWS NO ADDRESS SAYS THE FACILITY, with the phone's ink carrying the state.
  assertStringIncludes(
    accountBlock({ signedIn: true, relayOn: true }),
    '<span class="acctlabel">' + ROW_LABEL + "</span>",
  );
  // **AND ONE THAT KNOWS AN ADDRESS SAYS THE ACCOUNT, IN EVERY SIGNED-IN STATE** (owner, 2026-01-01): working and
  // not working alike, and the state stays where it was - the ink, `aria-pressed`, `data-state`, `data-press`.
  const signed: Array<[string, AccountView]> = [
    ["working", { signedIn: true, relayOn: true, email: "someone@example.com", relayLink: UP }],
    ["not working", {
      signedIn: true,
      relayOn: true,
      email: "someone@example.com",
      relayLink: TRYING,
    }],
  ];
  for (const [name, view] of signed) {
    const html = accountLine(view);
    assertStringIncludes(
      html,
      '<span class="acctlabel">someone@example.com</span>',
      name + ": a machine signed in with an address did not say the account",
    );
    assertEquals(
      html.includes('<span class="acctlabel">' + ROW_LABEL + "</span>"),
      false,
      name + ": the row still says the facility over the account",
    );
    // **AND THE FACILITY STILL LEADS THE NAME A READER HEARS AND A HOVER SHOWS, WITH THE VISIBLE WORD INSIDE
    // IT** (WCAG 2.5.3, Label in Name): `Remote access — <address>`, not the bare facility (which would drop the
    // visible label) and not the bare address (which would lose what the control is for).
    const name_ = ROW_LABEL + " — someone@example.com";
    assertStringIncludes(
      html,
      'aria-label="' + name_ + '"',
      name + ": the accessible name is not the facility + the visible word",
    );
    assertStringIncludes(
      html,
      'title="' + name_ + '"',
      name + ": the title is not the facility + the visible word",
    );
  }
  // **THE ADDRESS IS ESCAPED** - a value the account service answered, the same rule the phone's row follows.
  const hostileRow = accountLine({ signedIn: true, relayOn: true, email: 'a"b<c>d&e@x.test' });
  assertStringIncludes(
    hostileRow,
    '<span class="acctlabel">a&quot;b&lt;c&gt;d&amp;e@x.test</span>',
  );
  // AND THE NAME AND TITLE ARE ESCAPED THE SAME WAY: they are written into a double-quoted attribute.
  assertStringIncludes(
    hostileRow,
    'aria-label="' + ROW_LABEL + " — a&quot;b&lt;c&gt;d&amp;e@x.test" + '"',
  );
  assertStringIncludes(
    hostileRow,
    'title="' + ROW_LABEL + " — a&quot;b&lt;c&gt;d&amp;e@x.test" + '"',
  );
  assertEquals(
    hostileRow.includes("<c>"),
    false,
    "an address was written into the markup as markup",
  );
  // AND AN ADDRESS THAT IS ABSENT, EMPTY OR BLANK IS THE FACILITY AGAIN - never an empty label.
  for (const blank of [undefined, "", "   "]) {
    assertStringIncludes(
      accountLine({ signedIn: true, relayOn: true, email: blank }),
      '<span class="acctlabel">' + ROW_LABEL + "</span>",
      "an address of " + JSON.stringify(blank) + " was drawn as the label",
    );
    // AND THE NAME IS THE PLAIN FACILITY, with nothing dangling after the dash.
    assertStringIncludes(
      accountLine({ signedIn: true, relayOn: true, email: blank }),
      'aria-label="' + ROW_LABEL + '"',
      "an address of " + JSON.stringify(blank) + " left a name behind",
    );
  }
  // **AND A SIGNED-OUT MACHINE NEVER WEARS AN ADDRESS**: a credential left on disk with no account behind it
  // draws the plain facility (`AccountView.email`).
  assertStringIncludes(
    accountLine({ signedIn: false, relayOn: false, email: "someone@example.com" }),
    '<span class="acctlabel">' + ROW_LABEL + "</span>",
  );
});

Deno.test("account row: the row is reachable by the id the page and the rig look for", () => {
  // `#acctline` NAMES THE FORM, so a reader (the rig, `tests/loombot_page_assets_test.ts`) that asks for the
  // row finds one thing.
  const html = accountLine(ENABLE_SIGNED_OUT);
  assertStringIncludes(html, 'id="acctline"');
  assertStringIncludes(html, 'id="acctbtn"');
});

Deno.test("account row: aria-pressed says the state beside the name, in EVERY state", () => {
  // THE LABEL IS ONE NAME IN EVERY STATE AND THE INK IS COLOUR ALONE (owner, 2026-11-27/28), so `aria-pressed` is
  // the only way a reader that cannot see the phone learns whether this machine works. a3238282 put it on the
  // button; the merge 8408af1a (2026-11-27) kept the side without it, and three browser rigs reported it missing in
  // every state. Pinned here, without a browser, on the row and on the document a machine serves.
  const cases: Array<[string, AccountView, "true" | "false"]> = [
    ["not signed in", ENABLE_SIGNED_OUT, "false"],
    ["signed in, no link", ENABLE_SIGNED_IN, "false"],
    [
      "signed in, link reconnecting",
      { ...ENABLE_SIGNED_IN, relayOn: true, relayLink: TRYING },
      "false",
    ],
    ["working", { ...ENABLE_SIGNED_IN, relayOn: true, relayLink: UP }, "true"],
  ];
  for (const [name, view, pressed] of cases) {
    const html = accountLine(view);
    const button = html.match(/<button id="acctbtn"[^>]*>/)?.[0] ?? "";
    assertEquals(
      button.match(/aria-pressed="([^"]*)"/)?.[1] ?? null,
      pressed,
      name + ": the press's aria-pressed is wrong or missing: " + button,
    );
    // AND IT AGREES WITH THE STATE THE SCRIPT READS BACK, so the two cannot drift apart.
    assertEquals(
      button.includes('data-state="working"'),
      pressed === "true",
      name + ": aria-pressed and data-state disagree: " + button,
    );
    const served = servedPage({
      rows: [],
      provider: null,
      closeable: false,
      account: view,
      accountOrigin: DEFAULT_ACCOUNT_ORIGIN,
    });
    assertStringIncludes(
      served.match(/<button id="acctbtn"[^>]*>/)?.[0] ?? "",
      'aria-pressed="' + pressed + '"',
      name + ": the served document's row has no aria-pressed",
    );
  }
});
