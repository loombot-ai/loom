/**
 * THE PANEL'S ACCOUNT ROW, RENDERED FROM A VIEW (owner's decision, 2026-11-24): ONE BUTTON, ONE NAME, TWO RESTING
 * STATES, AND NO SENTENCE BESIDE THEM.
 *
 * **AND THE NAME IS THE SAME IN BOTH STATES** (the owner, 2026-11-28: a row is a THING, not an action). `Remote
 * access` is the facility, so the row does not rename itself when it turns on: the phone's ink and `aria-pressed` say
 * which state it is in, and what a press DOES is the card the working row puts up (`disable remote access`). The
 * claim below that used to read "its words name the action" is the one this file was changed to make.
 *
 * WHAT THIS FILE IS THE LEDGER OF. The row used to be a state in words - `loom online` / `loom offline`, a live
 * dot, and a `loom` door to the account page - over a press chosen by `signedIn` alone. Every part of that is
 * deleted, and the assertions below say so one part at a time, because a deletion that is only described comes
 * back: no state words, no dot, no door, no second press, no tooltip carrying the account id.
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
  ENABLING_LABEL,
  FAILED_LINE,
  PRESS_UNBIND,
  ROW_LABEL,
  SIGNED_OUT,
  UNSIGNED_LINE,
} from "../shared/account_line.ts";
import { DEFAULT_ACCOUNT_ORIGIN } from "../loombot/account.ts";
import { servedPage } from "../loombot/page_assets.ts";
import { PANEL_CSS } from "../shared/web_panel_css.ts";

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
  // AND THE SAME WORDS AS THE RESTING ROW: one name, two states (the owner, 2026-11-28).
  assertStringIncludes(up, 'aria-pressed="true"');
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
  assertStringIncludes(up, '<button id="acctbtn" class="open acctbtn rowthing" type="submit"');
  assert(
    up.indexOf('<form id="acctline"') < up.indexOf("<button") &&
      up.indexOf("</form>") > up.indexOf("<button"),
    "the press is inside the form, so a script-less load posts it: " + up,
  );
});

Deno.test("account row: the state words, the dot, the door and the second press are GONE", () => {
  // THE LEDGER, one gone thing at a time. Each of these was on this row the day before the decision.
  const views: readonly AccountView[] = [
    SIGNED_OUT,
    ENABLE_SIGNED_IN,
    { signedIn: true, account: ACCOUNT, relayOn: true, relayLink: TRYING },
    { signedIn: true, account: ACCOUNT, relayOn: true, relayLink: UP },
  ];
  for (const view of views) {
    const html = accountBlock(view);
    for (
      const gone of [
        'class="dot', // the coloured dot
        "acctstate", // `<span class="acctstate">online</span>`, and the "on your phone" invitation
        "acctlink", // the `<a class="acctlink">loom</a>` door
        "acctrow", // the `<p class="acctrow">` the words lived in
        "acctget", // "Reach this machine from your phone."
        ">online<",
        ">offline<",
        "on your phone",
        "Use from another device",
        "title=", // the tooltip that carried the binding and the account id
        ACCOUNT, // an opaque id is not a sentence, and it is not on the row at all
      ]
    ) {
      assert(!html.includes(gone), "the row still carries " + JSON.stringify(gone) + ": " + html);
    }
    // AND NOTHING IN IT IS A PARAGRAPH OF EXPLANATION: the only prose on the row is the label, the one line a
    // failed press leaves, and - on an UNSIGNED machine only - the one sentence about what a phone can do with it
    // (the owner, 2026-11-26). A third paragraph is how the old row comes back. (Which state this is comes off the
    // markup, not out of this test: a test that re-derived `working` would agree with itself while the row
    // disagreed.)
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
    for (const gone of ["acctline", "acctbtn", ROW_LABEL]) {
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
    assertStringIncludes(phone, 'id="acctmail" class="rowtext acctmail">account</span>');
    // AND NO HOLE SHIPS AT ALL any more: the edge could never fill one - it holds no session - which is how the cell
    // came to be a dot and nothing else.
    assertEquals(phone.includes("{{"), false, "the phone's row still carries a slot");
  }
});

Deno.test("account row: the phone's row carries the MACHINE'S answer, and escapes it", () => {
  // **THE ADDRESS IS A FACT OF THE MACHINE NOW** (2026-11-27): the credential a machine binds with carries it
  // (`loombot/account.ts` `AccountFile.accountEmail`), so the document THIS MACHINE serves has it in the cell
  // before any script runs - no request, no cookie, and nothing to wait for. The edge's own document cannot,
  // and the word is what it keeps writing.
  const mine = accountBlock({ signedIn: true, relayOn: true, email: "owner@example.test" }, true);
  assertStringIncludes(mine, 'id="acctmail" class="rowtext acctmail">owner@example.test</span>');
  // AND A CREDENTIAL THAT NAMES NO ADDRESS DRAWS EXACTLY WHAT IT DREW BEFORE THE FIELD EXISTED, byte for byte -
  // which is what keeps the edge's committed document from moving with this change.
  const none = accountBlock({ signedIn: true, relayOn: true }, true);
  assertStringIncludes(none, 'id="acctmail" class="rowtext acctmail">account</span>');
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
  // AND THE LOCAL ROW IS UNTOUCHED: it is one press, and an address beside it would be a second thing to read
  // on a control that does one thing (`AccountView.email` says so).
  const local = accountBlock({ signedIn: true, relayOn: true, email: "owner@example.test" });
  assertEquals(
    local.includes("owner@example.test"),
    false,
    "the local row started printing the address",
  );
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

Deno.test("account row: it wears the Settings row's own shape", () => {
  // **THE SAME CLASS AS THE SETTINGS ROW** (owner, 2026-11-24: one full-width button, styled exactly like the row
  // under it). The class is what makes them one column, so it is asserted where both halves live: the markup
  // wears `open`, and the panel's stylesheet is what gives `open` its width, height, border and type.
  const html = accountBlock(ENABLE_SIGNED_OUT);
  assertStringIncludes(html, 'class="open acctbtn rowthing"');
  // **AND THE MARKER CLASS IS THE CASE GATE'S** (`test/browser-test/role_gate.ts`, role 11): the row NAMES A THING, so
  // its label starts with a capital and carries no press verb - it is how the gate finds this row without naming its
  // id, which is what keeps the claim alive across a rename.
  assertStringIncludes(html, "rowthing");
  // **AND IT IS A GRID WITH A NAMED LEADING CELL** (the owner, 2026-11-26): `display:block` with CENTRED text is
  // what made the drawer's three rows three insets - the phone pushed the press's words to ~155px while `Settings`
  // started at ~110 - so the class draws a full-width control whose FIRST column is the reserved glyph slot, which
  // is what puts the words of every row at one x.
  assert(
    PANEL_CSS.includes(
      "#panel .open { display:grid; grid-template-columns:var(--rowglyph) minmax(0,1fr);",
    ),
    "the class the rows share no longer reserves the leading cell that lines their words up",
  );
  assert(
    PANEL_CSS.includes("#panel { --rowglyph:"),
    "the reserved cell has no width of its own, so every row would reserve a different one",
  );
  // **AND THE DRAWER A PHONE IS SERVED RESERVES NONE OF IT** (the owner, 2026-11-27: `woods.xi…` began further right
  // than the `Settings` under it). `.acctgo` is the phone's account row and nothing else in the tree wears it, so it is
  // the whole test: a drawer holding one leads with no glyph anywhere, and its words start at the row's own padding.
  // The machine's page cannot match this - its account row is `#acctbtn`, a press with a drawn phone in the cell.
  assert(
    PANEL_CSS.includes("#panel:has(.acctgo) .open { grid-template-columns:minmax(0,1fr) }"),
    "the phone's drawer still reserves a leading cell no row of it fills",
  );
  // **AND NOTHING IN THE ROW SETS A LINE HEIGHT OF ITS OWN** (measured 2026-11-29): every element of a drawer row
  // takes the ONE line the row draws itself with, which is what makes the three rows one height whatever element
  // each of them is. It carried an inline `line-height:inherit` until today - the answer to a `<button>` defaulting
  // to `normal` where an `<a>` inherits - and `inherit` took the FORM's, the body's 1.5, where the row says 1.4: the
  // machine's row measured 39px against the other two at 37.6. Measured in
  // `test/browser-test/settings_page_shots.ts` (one box, three times) and `remote_row_shots.ts` (14px/21px against
  // 14px/19.6px).
  assertEquals(
    html.includes("line-height"),
    false,
    "an element of the account row sets a line height of its own",
  );
  const openAt = PANEL_CSS.indexOf("#panel .open {");
  assert(openAt > 0, "the drawer row's own rule is gone");
  assertStringIncludes(
    PANEL_CSS.slice(openAt, PANEL_CSS.indexOf("}", openAt)),
    "line-height:var(--lh-label)",
    "the row's one line height is not the rule that draws the row",
  );
});

Deno.test("account row: ONE name in both states, the word a press says in flight, and the line it leaves", () => {
  // ONE COPY EACH, exported, because the SCRIPT writes the middle one and a test that spelled it again would pass
  // while the two disagreed.
  assertEquals(ROW_LABEL, "Remote access");
  assertEquals(ENABLING_LABEL, "enabling…");
  assertEquals(FAILED_LINE, "Couldn't turn it on. Try again in a moment.");
  // THE LABEL IS ITS OWN SPAN, and that is the script's contract: it swaps the word and leaves the phone where
  // it is (`client/panel.js` `acctLabel`), so the icon cannot be lost to a `textContent = ""`.
  assertStringIncludes(accountBlock(ENABLE_SIGNED_OUT), '<span class="acctlabel">');
  // **AND A WORKING MACHINE SAYS THE SAME WORDS** (the owner, 2026-11-28): the row is a THING, so its label is the
  // facility's and never the press's. What changes is the ink, `aria-pressed`, and the route the press posts to.
  const workingRow = accountBlock({ signedIn: true, relayOn: true });
  assertStringIncludes(workingRow, '<span class="acctlabel">' + ROW_LABEL + "</span>");
  assertStringIncludes(workingRow, 'aria-pressed="true"');
  assertStringIncludes(accountBlock(ENABLE_SIGNED_OUT), 'aria-pressed="false"');
  // AND NO STATE OF THE ROW OPENS ITS LABEL WITH A VERB - the two words that named the presses, and the capitalised
  // in-flight word, are gone from the markup. This is the half a case rule cannot see on its own: both old labels
  // started with a CAPITAL and were still actions in a thing's place.
  for (const gone of ["Enable remote access", "Disable remote access", "Enabling…"]) {
    for (
      const [state, html] of [
        ["resting", accountBlock(ENABLE_SIGNED_OUT)],
        ["bound and not reachable", accountBlock(ENABLE_SIGNED_IN)],
        ["working", workingRow],
      ] as const
    ) {
      assert(!html.includes(gone), "the " + state + " row still says " + JSON.stringify(gone));
    }
  }
});

Deno.test("account row: the row is reachable by the id the page and the rig look for", () => {
  // `#acctline` NAMED THE OLD `<p>`; it names the form now, so a reader (the rig,
  // `tests/loombot_page_assets_test.ts`) that asks for the row still finds one thing.
  const html = accountLine(ENABLE_SIGNED_OUT);
  assertStringIncludes(html, 'id="acctline"');
  assertStringIncludes(html, 'id="acctbtn"');
});
