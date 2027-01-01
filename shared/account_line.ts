// THE ACCOUNT, AS THE PANEL STATES IT: ONE BUTTON in the drawer's first row, and the words on it say what
// pressing it does.
//
// WHAT IT REPLACED, AND WHY NONE OF IT IS KEPT (owner's decision, 2026-11-24). The row used to be a STATE IN
// WORDS - `loom online` / `loom offline` with a `loom` door to the account page and a coloured dot - with a
// press under it chosen by `signedIn` alone. So a machine that WAS bound and had lost its link offered
// `Disable remote access`: the one press that cannot help it, on the one row a person reads to find out why
// their phone says nothing. The state words, the dot, the door and the second press are DELETED, not hidden:
// one row, one press, and the two are the whole of this file.
//
// **`working` IS ONE FACT, AND IT IS NOT `signedIn`.** Working means THIS MACHINE IS CONNECTED, SO YOUR PHONE
// CAN OPEN IT NOW - a live link to the relay, because that is the thing a phone opens. It does NOT mean "bound"
// (a machine can hold a lease and have nothing dialling: that is the state this row exists for) and it does NOT
// mean "a socket is open" (a link that is dialling owns one for the moment before it is refused, and a person
// reading "working" then would be told their phone works when it does not). Whoever re-derives this row starts
// from those two sentences, not from the two fields.
//
// FIVE STATES. Two are the server's, and are in the bytes a request is answered with:
//
//   enable    the phone in grey. NOT SIGNED IN, and SIGNED IN WITH NO LIVE LINK - and it is ONE row for both,
//             deliberately. Pressing it does whatever this machine needs (ask for a code and bind, or re-read
//             the lease and dial), and the person never learns which: two rows that differed would tell them,
//             and the difference is the machine's business. The two differ only in their form's `action`,
//             which is invisible, and - on a machine whose credential names an address - in the words.
//   working   the phone in green. The link is live. THE ONE PRESS THAT TAKES SOMETHING AWAY, so it asks first:
//             the script puts the page's card in front of the POST (2026-11-28), and a page whose script never
//             runs posts the form itself.
//
// **THE WORDS ARE THE SAME IN BOTH SERVER STATES** (owner, 2026-01-01): the ACCOUNT'S ADDRESS when this machine
// is signed in and its credential carries one, and `Remote access` - the facility's name - otherwise. See
// `rowLabel` below. So the words never say "on" or "off", and a machine that is signed in draws its account's
// row.
//
// Three are the press's own, and belong to the script (`client/panel.js` `acctPress`), because they are about
// a press that is in flight and no server knows about it:
//
//   enabling  `Enabling…`, DISABLED, the phone in grey. A press must answer on the spot or a person presses it
//             three times and does three things.
//   failed    back to the words the row had before the press (`acctRest`), with ONE line under it: "Couldn't
//             turn it on. Try again in a moment." Said once, and cleared by the next press - "pressed it and
//             nothing happened" is how a button dies.
//
// **THE STATE IS THE PHONE'S INK AND `aria-pressed`, NEVER THE WORDS** (owner, 2026-11-27, and 2026-01-01 for
// the account label): colour alone says nothing to a colour-blind person or in sunlight, which is what
// `aria-pressed` is for, and a word that said on or off would be a second copy of the state.
//
// THE ROW IS THE `Settings` ROW'S TWIN: it wears the same `class="open"` - one full width, one border, one
// type, one gap - because they are the drawer's two controls and a person reads them as one column. THE FEW
// STYLES THAT ARE INLINE ARE HERE BECAUSE THEY ARE THE ROW'S OWN SHAPE, not the page's: the icon's size and ink
// belong to the state this function is drawing, and the stylesheet is a separate file this change does not own.
//
// THE STATE IS RENDERED, NOT SCRIPTED. What the machine IS, is in the document a request is answered with, and a
// page whose script never runs still says it: the script adds the two states a press creates, and it reads the
// server's own row back to know what a press came to (`acctPress`), so no label is written twice.
import { PHONE_MARK } from "./row_icons.ts";

/**
 * THE ACCOUNT AS THE ROW SEES IT. The names are the caller's (`loombot/routes.ts` `accountView`), and the
 * decision this row makes from them is `working` below - stated there, because it is the one judgement in the
 * file and it was wrong once.
 */
export interface AccountView {
  /**
   * This machine holds an account FOR THE ACTIVE STACK: the workdir's own `<scope>/.loom/account.json` reads
   * back as one only while the origin it carries is the environment's (`loombot/account.ts`).
   */
  readonly signedIn: boolean;
  /**
   * THE ACCOUNT THIS MACHINE IS BOUND TO, as the account service names it. **NOTHING HERE PRINTS IT** - the
   * row is one press and an opaque id is not a fact a person acts on - and the field stays because the caller
   * states it and its own signature is not this file's to change.
   */
  readonly account?: string | undefined;
  /**
   * **THE ADDRESS THIS MACHINE IS BOUND TO, WHEN ITS CREDENTIAL NAMES ONE** (2026-11-27). It is the
   * `account_email` the account service answered at bind time (and again on every renewal, which is how a
   * credential written before the field existed gets one without a re-bind), read back off
   * `<scope>/.loom/account.json` by the caller - so it costs no request, and a phone's row has it in the
   * document's own first paint.
   *
   * ABSENT IS THE ORDINARY OLD-INSTALL STATE AND NOT AN ERROR: a credential from before the field, or an account
   * no provider named, leaves it off, and every reader falls back exactly as it did before the field existed.
   *
   * **BOTH ROWS READ IT NOW** (owner, 2026-01-01): the phone's row (`phoneRow`) says the address, else `account`;
   * and the LOCAL row wears the address as its LABEL whenever this machine is signed in and the address is known,
   * so the desktop row and the phone row say the same thing. The facility stays named in front of the visible
   * word on `aria-label`/`title` (`Remote access — <address>`), which is what WCAG 2.5.3 asks for.
   */
  readonly email?: string | undefined;
  /** Whether the relay's box says the link is up (`loombot/serve.ts`). The fallback for `relayLink`. */
  readonly relayOn: boolean;
  /**
   * THE LINK'S OWN STATE, when the caller knows it. Absent means "not known", and `relayOn` is then the whole
   * answer - which is what a caller that predates the field gets, and what a test that knows no link renders.
   */
  readonly relayLink?: RelayLinkView | undefined;
}

/**
 * A LINK AS THE ROW READS IT. THREE WORDS AND AN INSTANT, and they are the PANEL's words rather than the wire's
 * (`relay/protocol.ts` `ConnectionState`): this module is rendered by the edge's built document too and may
 * not drag the wire into a browser bundle, so the mapping lives in `loombot/serve.ts`, which knows both.
 *
 * ONLY `state` IS DRAWN NOW, and it is drawn as the one question the row asks: connected, or not. `since` and
 * `why` stay in the type because the box answers with them and a reader of a log wants them; the row has no
 * sentence to put them in.
 */
export interface RelayLinkView {
  readonly state: "connected" | "reconnecting" | "off";
  /** Epoch milliseconds the state began at. */
  readonly since: number;
  /** Why this machine cannot dial at all, when it has a relay section and no link (`loombot/relay.ts`). */
  readonly why?: string | undefined;
}

/** THE VIEW A CALLER THAT KNOWS NOTHING GETS, and what a one-argument `homePage` renders. */
export const SIGNED_OUT: AccountView = { signedIn: false, relayOn: false };

/**
 * WHERE THE ROW GOES IN THE SKETCH. `servedPage` replaces it with the request's own view: a skeleton is built
 * ONCE, at build time, and the state of a machine's account is not a fact of the build.
 */
export const ACCOUNT_SLOT = "\u0000account\u0000";

/**
 * THE FACILITY'S NAME: the row's words whenever there is no account to name, and ALWAYS what the button's
 * `aria-label` and `title` OPEN with - because the visible word is an account address once the machine is
 * signed in and knows one (`rowLabel` below), and WCAG 2.5.3 (Label in Name) wants the visible word INSIDE the
 * accessible name. One copy, so a test and the script read the same.
 */
export const ROW_LABEL = "Remote access";
export const ENABLE_LABEL = "Enable remote access";
/** THE CONFIRMATION CARD'S ACTION, lower case because it is what a press DOES (the row says `Remote access`). */
export const DISABLE_LABEL = "disable";

/**
 * **THE THREE ACTS A PRESS CAN BE**, as the token the form carries and the script reads (`client/panel.js`
 * `acctPress`). Exported rather than spelled twice, because the markup and the script have to agree about the
 * SAME string: a token the script does not know is a plain POST, which is exactly what the confirm exists to
 * put in front of.
 *
 *   bind     a machine with no account: a NAVIGATION to the account service's page, the code prefilled.
 *   dial     a bound machine whose link is down: fetched, because the answer is on this machine.
 *   unbind   a WORKING machine: the one press that takes access away, so it is ASKED first.
 *
 * AND `bind` IS ALSO THE PRESS OF A BOUND MACHINE LOOMBOT REFUSES TO DIAL (`cannotDial`): the bind writes the address.
 */
export const PRESS_BIND = "bind";
export const PRESS_DIAL = "dial";
export const PRESS_UNBIND = "unbind";

/**
 * **THE PRESS THAT TAKES ACCESS AWAY ASKS FIRST** (the owner, 2026-11-28: 加上确认). The row's form is a plain
 * POST to `/apis/account/unbind`, so one press used to turn remote access off with no question - and a phone
 * that was using it dropped in the same second. No script, no card, no undo.
 *
 * THREE STRINGS, ONE COPY EACH, because three readers have to agree about them: the script draws them into the
 * page's one card (`dialogConfirm`, which is `dialogOpen`), the page tests assert them, and the browser rig reads
 * them back off the screen. THE SENTENCE IS WHAT IS ACTUALLY LOST - not "are you sure" - and it names the thing
 * that stops working: the phone that is holding this machine right now.
 */
export const UNBIND_TITLE = "disable remote access";
export const UNBIND_LOSS =
  "Your phone will not be able to open this machine until you turn it back on.";
/** The card's action, in the page's one BOX and its danger ink: it takes access away. */
export const UNBIND_LABEL = "disable";
/** What a press says while it is in flight: the answer a press owes on the spot. */
export const ENABLING_LABEL = "Enabling…";
/** What a press says when it did not end in a working machine. Said once, and cleared by the next press. */
export const FAILED_LINE = "Couldn't turn it on. Try again in a moment.";
/**
 * THE ONE SENTENCE AN UNSIGNED MACHINE IS OWED (the owner, 2026-11-26). `Enable remote access` is the drawer's
 * first row, and on a machine with no account it is a control whose REASON is nowhere on the screen: the account
 * page is the only other place that says what a phone has to do with this machine, and a person with no account
 * has no reason to go looking there. So the row says it, UNDER ITSELF, in a row's meta type - only there, and
 * only while the machine is unsigned.
 */
export const UNSIGNED_LINE = "Use loom from your phone.";

/**
 * **WHETHER REMOTE ACCESS IS WORKING: this machine is connected, so your phone can open it now.**
 *
 * A SIGNED-OUT MACHINE IS NEVER WORKING, whatever the box says: the link outlives a sign-out for a moment (an
 * unbind stops it, and the stop is not instant), so a box that still reports `connected` must not draw a
 * working row on a machine with nothing behind it.
 */
function working(view: AccountView): boolean {
  if (view.signedIn !== true) return false;
  const link = view.relayLink ?? null;
  return link === null ? view.relayOn === true : link.state === "connected";
}

/** THE INK THE ICON WEARS: the theme's green while the machine works, its grey while it does not. */
const INK_ON = "var(--ok)";
const INK_OFF = "var(--dim)";

/**
 * THE PHONE, DRAWN IN THE INK OF THE STATE AND SIZED BY THE TEXT IT SITS BESIDE (the rule `./row_icons.ts` states:
 * one drawing per row, one set of attributes, one place they are written).
 *
 * **THE PHONE IS A CHARACTER IN FRONT OF THE LABEL, NOT A CELL BESIDE IT** (the owner, twice - the second time
 * after a rule gave the cell up on this row alone, which left the drawer with two left edges). It is INLINE, in
 * the words' own line and inside the row's one text run (`press` below wraps both in `rowtext`), so the drawer's
 * three rows start at the row's own padding. The gap to the label is spent on this SPAN by the stylesheet
 * ('#panel .open .rowicon'), because a fixed 1em box cannot own a margin on the svg inside it.
 * ITS INK IS THE STATE'S and its size is the text's. Nothing reserves a cell for it, so its left edge IS the row's
 * own padding - and since 2026-12-02 it is one of THREE marks that all start there (the gear on `Settings` and the
 * plus on `new session…`, `./row_icons.ts`).
 */
function phoneIcon(ink: string): string {
  return '<span class="accticon" aria-hidden="true" style="display:inline-block;width:1em;height:1em;' +
    "color:" + ink + '">' +
    PHONE_MARK.replace("<svg ", '<svg style="display:block;width:1em;height:1em" ') +
    "</span>";
}

/**
 * ONE PRESS. `act` is what the SCRIPT must do about it, and EVERY press has one now: the two enables
 * (`PRESS_BIND`, `PRESS_DIAL`) and the working machine's `PRESS_UNBIND`.
 *
 * **AND A PRESS THE SCRIPT NEVER SEES IS STILL A PRESS THE FORM MAKES**: the button is a `type="submit"` inside
 * a `method="post"` form with this `action`, so a page whose script never runs posts exactly as it always did.
 * That is the progressive half of the confirm - the token ADDS a question in front of the POST and takes nothing
 * away from the load that has no script at all.
 *
 * **AND THE BUTTON CARRIES NO LINE HEIGHT OF ITS OWN** (6010ac7b, dropped by the merge 8408af1a, restored 2026-12-20):
 * `#panel .open` sets the drawer rows' one line (`--lh-label`). An inline `line-height:inherit` took the FORM's,
 * the body's 1.5, and the row measured 39px against Settings' 37.6 (14px/21px against 14px/19.6px).
 * **`aria-pressed` SAYS THE STATE BESIDE THE NAME** (a3238282, dropped by the merge 8408af1a, restored 2026-12-20):
 * the label may be an ACCOUNT ADDRESS (owner, 2026-01-01), and the ink is colour alone, so `aria-pressed` is what
 * tells a reader that cannot see the phone whether this machine works - `true` exactly when it does.
 * `client/panel.js` `acctTake` copies it (and the words) off the server's row after a press.
 *
 * **AND THE FACILITY IS STILL NAMED IN EVERY STATE, WITH THE VISIBLE WORD INSIDE THE NAME** (WCAG 2.5.3, Label
 * in Name, raised in review of the account label): the accessible name and `title` are `ROW_LABEL` where the
 * label is the facility's name, and `ROW_LABEL + " — " + label` where the label is an account address - so
 * the visible word is a SUBSTRING of what a screen reader announces, and a hover over an address the row had
 * to shorten still shows all of it. THIS NAME IS THE SERVED ROW'S OWN, so the script reads it back off the row
 * after a press (`client/panel.js` `acctTake`): a press that lands an account changes it.
 *
 * `data-state` IS THE FACT THE SCRIPT READS BACK: it never guesses whether the machine works, it asks the
 * server for this row again and looks (`client/panel.js` `acctPress`).
 */
function press(
  action: string,
  state: "enable" | "working",
  act: "bind" | "dial" | "unbind",
  ink: string,
  label: string,
): string {
  // THE NAME A READER HEARS AND A HOVER SHOWS: the facility's name, with the visible word inside it when that
  // word is an account address (WCAG 2.5.3 Label in Name). `label` is ALREADY escaped (`rowLabel`), and it is
  // written into a double-quoted attribute with its quotes escaped, so the escaping holds here too.
  const name = label === ROW_LABEL ? ROW_LABEL : ROW_LABEL + " — " + label;
  return '<form id="acctline" class="acctpress" method="post" action="' + action + '"' +
    ' data-press="' + act + '"' +
    ' style="width:100%;margin:0"><button id="acctbtn" class="open acctbtn" type="submit" data-state="' +
    state + '" aria-pressed="' + (state === "working") +
    '" aria-label="' + name + '" title="' + name +
    '"><span class="rowtext">' + phoneIcon(ink) +
    '<span class="acctlabel">' + label + "</span></span></button></form>";
}

/**
 * THE ROW ITSELF, from a view: the one press this machine can use.
 *
 * THE TWO ENABLE FORMS POST TO DIFFERENT ROUTES AND THAT IS NOT A SECOND ACTION: which route answers a press is
 * the server's business, and a person cannot see it. It is `/apis/account/bind` on a machine with no account,
 * because that is the flow that asks the account service for a code and hands the browser to the page that
 * takes it - and an ALREADY bound machine answers that same route with a 303 and nothing else (a second code
 * would redeem a second device row for one machine), which is exactly why the redial cannot go through it.
 * COLLAPSING THE TWO INTO ONE URL IS A CHANGE IN `loombot/routes.ts` - the file another lane holds - and it is
 * what this row would rather have; until then the two enables are byte-identical apart from that attribute.
 */
/**
 * THE SENTENCE UNDER AN UNSIGNED ROW, AND WHY IT IS A SEPARATE ELEMENT RATHER THAN MORE WORDS ON THE PRESS.
 *
 * A sentence inside the button becomes part of its LABEL, to a person and to a screen reader alike - so what is
 * under the row is a paragraph of its own, drawn here and not by the script (no script writes prose into a page,
 * which is the same rule the failure line follows one line down). It is drawn for the UNSIGNED machine only:
 * signed in, the press is a repair and the person already has the account.
 *
 * ITS TYPE IS A ROW'S META LINE (--type-meta, --dim) and its LEFT EDGE is the row's TEXT, not the row's box: every
 * row of the drawer starts its words at the row's own padding, so the sentence pays that same one step and reads as
 * belonging to the row above it rather than as a fourth inset. The stylesheet holds both halves (.acctwhy).
 */
function unsignedWhy(view: AccountView): string {
  return view.signedIn === true ? "" : '<p id="acctwhy" class="acctwhy">' + UNSIGNED_LINE + "</p>";
}

/**
 * **A MACHINE LOOMBOT WILL NOT DIAL IS NOT OFFERED A DIAL** (2026-12-20). `relayLink.why` is set for exactly one
 * case: the machine is bound and `loombot/relay.ts` refused to start the link at all - today, because `relay.url`
 * names the id this key makes for ANOTHER port ("not dialling - relay.url names device X but this key on port N
 * belongs to device Y"). A dial re-reads that same section and is refused again, so the row used to offer the one
 * press that cannot work, over and over (`test/browser-test/bind_dials_same_id.ts`: three dials, never working).
 * The repair loombot names is an address for THIS server, and the press that writes one is the bind
 * (`loombot/account.ts` `relaySectionFor`). `POST /apis/account/bind` already binds a machine whose credential
 * names another server (`loombot/routes.ts`, "binding this one"), so the row offers the bind here: one press, no
 * confirm card (it takes nothing away), and the address and the credential both come back naming this server.
 */
function cannotDial(view: AccountView): boolean {
  const why = view.relayLink?.why;
  return view.signedIn === true && typeof why === "string" && why !== "";
}

/**
 * **THE ROW'S WORDS: THE ACCOUNT WHEN THERE IS ONE, THE FACILITY OTHERWISE** (owner, 2026-01-01).
 *
 * THE PHONE'S ROW ALREADY DOES THIS (`phoneRow` below): the address when this machine knows one, the word
 * `account` until it does. The local row now says the same thing, so a person reading the drawer on the machine
 * and on the phone reads the same word in the same place, and a machine that IS signed in draws the ACCOUNT's
 * row rather than a generic control.
 *
 * THE ADDRESS IS A VALUE THE ACCOUNT SERVICE ANSWERED, so it is ESCAPED (`esc`) exactly as the phone's row
 * escapes it. **THE SIGNED-IN STATE DECIDES, NOT THE FIELD ALONE**: a credential left on disk with no account
 * behind it draws the plain facility, and an absent, empty or blank address turns back into `ROW_LABEL` rather
 * than an empty label - "signed in and nothing to name" is the ordinary old-install state.
 *
 * AND THE STATE IS WHERE IT WAS: the ink, `aria-pressed`, `data-state` and `data-press` are unchanged in every
 * state; only the words (and the phone's colour) move.
 */
function rowLabel(view: AccountView): string {
  const known = view.signedIn === true && typeof view.email === "string" ? view.email.trim() : "";
  return known === "" ? ROW_LABEL : esc(known);
}

export function accountLine(view: AccountView): string {
  const label = rowLabel(view);
  if (working(view)) {
    // THE WORDS ARE THE ACCOUNT WHEN IT IS KNOWN, the facility otherwise (`rowLabel` above); the phone icon's ink
    // still says on or off, and the verb lives in the confirmation card, where the press that acts is.
    return press("/apis/account/unbind", "working", PRESS_UNBIND, INK_ON, label);
  }
  // A BOUND MACHINE THAT CAN DIAL GETS THE DIAL; ONE WITH NO ACCOUNT, OR ONE LOOMBOT REFUSES TO DIAL, GETS THE BIND.
  const dial = view.signedIn === true && !cannotDial(view);
  return press(
    dial ? "/apis/account/relay" : "/apis/account/bind",
    "enable",
    dial ? PRESS_DIAL : PRESS_BIND,
    INK_OFF,
    label,
  ) +
    unsignedWhy(view) +
    // THE ONE LINE A FAILED PRESS LEAVES, drawn here and hidden: the script unhides it, so the sentence a person
    // reads is in the document before the press that needs it, and no script writes prose.
    '<p id="accterr" class="accterr" hidden style="margin:var(--sp-1) 0 0;font-size:var(--type-meta);' +
    'color:var(--dim)">' + FAILED_LINE + "</p>";
}

/**
 * THE BLOCK: the row, and whether it is drawn at all.
 *
 * **A PHONE GETS NO ROW** (2026-11-24). `onRelay` is true when the request came down this machine's relay link,
 * which makes the reader a PHONE - and `loom-hq/apps/loom-relay/remote.ts` argues why a phone is offered no
 * control here, in the words it was written in: it holds neither credential that could authorise one (the
 * account session, or this machine's own key), so a press would be "an action offered on a premise this Worker
 * cannot check". Measured 2026-10-16: the owner's phone showed Unbind, because this row was drawn for every
 * signed-in request without asking who was reading. There is nothing else to draw either - the state words are
 * gone, and a phone reading "it is on" about the machine it is holding is a sentence nobody needs.
 *
 * **AND A PHONE GETS A ROW OF ITS OWN NOW** (the owner, 2026-11-26): the account's address, or the word `account`
 * until one is known, and the press goes to the RELAY'S OWN ROOT - `/`, the servers page, on the origin the phone's
 * document is already on. It leads with no mark and reserves no cell, and `phoneRow` below is where both are argued.
 *
 * IT TAKES NO ORIGIN ANY MORE (2026-11-27): the row used to be `<account origin>/account`, so this function carried
 * the ACCOUNT SERVICE's origin for it, and a rig proved what that costs - a document built for one deployment could
 * draw a row pointing at another's account. The row's destination is now its OWN origin, and a document cannot come
 * to disagree with itself about where it lives. `loombot/page_assets.ts` still carries `accountOrigin` for the
 * settings page's traces link, which is a different reader of the same fact.
 */
export function accountBlock(
  view: AccountView | string,
  onRelay = false,
): string {
  if (typeof view === "string") return view;
  // A PHONE'S ROW CARRIES THIS MACHINE'S OWN ANSWER WHEN IT HAS ONE (2026-11-27): the caller read the address
  // off the credential, so it is in the document before any script runs and no request is spent on it.
  if (onRelay) return phoneRow(view.email ?? "");
  return accountLine(view);
}

/**
 * **THE PHONE'S ONE ROW: THE ACCOUNT IT CAME FROM** (the owner, 2026-11-26).
 *
 * WHY IT IS NOT THE LOCAL ROW. A phone holds neither credential that could authorise a press on the machine (see
 * `accountBlock` above), so the press it can make is the one thing that is entirely its own: the way BACK to the
 * account. Without it a phone that opened one machine's panel was trapped in it - the only other door was the back
 * button, which on a phone is not a door.
 *
 * **WHERE IT GOES IS THE DOCUMENT'S OWN ORIGIN, AT ITS ROOT** (the owner, 2026-11-27 - the day after it became
 * `<account origin>/account`, and for a measurement that beats that argument). `https://relay.loombot.ai/` answers 200
 * with `<title>Your servers - loom</title>` and `<html class="acct">`: it IS the servers page, the same list a phone
 * came from, served BY THE ORIGIN THE PHONE'S DOCUMENT IS ALREADY ON. Three consequences and every one of them is a
 * reason:
 *   - the account cookie rides with no CORS at all, because nothing crosses an origin;
 *   - the installed home-screen app stays inside ONE origin instead of bouncing the person out of it - the two files
 *     that make it installable, `/manifest.webmanifest` and `/apple-touch-icon.png`, are on this origin too;
 *   - and a root-relative `/` is the one address this row can name WITHOUT BEING TOLD ONE: no build constant, no
 *     `LOOM_ACCOUNT_ORIGIN`, nothing a deployment standing beside another account could leave stale.
 * AND `/` IS THE RELAY'S ROOT IN EVERY DOCUMENT THIS ROW IS DRAWN IN. A machine's page opened directly draws
 * `#acctbtn` instead - this function is only reached through `onRelay` - and a machine's page that DID come down the
 * relay is served under the relay's own origin, so `/` is that same servers page there.
 *
 * **AND THE IN-PAGE SWITCHER HAS TO BE TOLD** (`client/conversation.js`'s document click handler): it takes every
 * `.open` row of the same origin, `.acctgo` wears `.open` for its SHAPE, and `sessionAt("/")` would switch this
 * document to the picker instead of opening the servers page. That is the defect the previous href fixed by being
 * another origin, so the row is now named in that handler's exclusion list beside `#provbtn`, for the same reason:
 * it is a door OUT of this document.
 *
 * **THE WORDS ARE THE ADDRESS, AND `account` UNTIL ONE ARRIVES.** Since 2026-11-27 the address IS a fact of the
 * machine: the credential a machine binds with carries it (`loombot/account.ts` `AccountFile.accountEmail`, the
 * `account_email` of `POST /apis/device/token`, and of every renewal), so a document THIS MACHINE serves puts it
 * in the cell before any script runs and no request is spent on it. THE BUILD'S DOCUMENT STILL CANNOT: one
 * document serves every machine (`tools/client_build.ts`), so what it writes is the word `account`, and the page
 * asks the account service then - `GET /apis/servers` answers `account_email` and wants the BROWSER's session,
 * which the phone has on the same site (`client/panel.js` asks with the cookie it already holds, and it asks
 * ONLY when the machine named no address). Two answers, and the machine's own is the one preferred.
 *
 * **NO MARK IN THE GUTTER, AND THEN NO CELL EITHER** (the owner, 2026-11-27, from two screenshots in one day).
 * THE DOT WENT FIRST (his words: *那个绿点可以去掉或者放后面免得影响其他按钮的对齐*): it was green while the link to the
 * machine was up and grey while it was not, which was WRONG in the one state a phone is ever in - mid-conversation
 * it read grey while the person was using the machine, because what painted it (`whenCarried`) is when the link
 * FIRST answered, not whether it is up now. **On a phone the page arriving IS the proof that the machine can be
 * reached**, so a mark that can disagree with the page it sits on is worse than no mark.
 * THEN ITS SLOT WENT (his next screenshot: `woods.xi…` starting FURTHER RIGHT than the `Settings` under it). The row
 * had kept the glyph's cell - an empty span, exactly as `Settings` has - on the argument that a reserved cell is what
 * puts the drawer's three words at one x. That argument holds only where a row LEADS with something: in the drawer a
 * phone is served, NOTHING leads with anything, so the cell was an indent with nothing in it and every word sat 25px
 * right of the row's own padding for no reason. The cell is gone from the markup and the reservation is gone from the
 * drawer (`shared/web_panel_css.ts`, `#panel:has(.acctgo)`), so the three words line up at the row's padding - one x,
 * measured at 390x844. AND IT IS THE MACHINE'S DRAWER TOO NOW: neither drawer reserves a cell, and the machine's
 * phone is a character in front of its words (`phoneIcon` above) instead of being the one thing a cell was kept for.
 *
 * AND NOTHING HERE IS ESCAPED OR WHITELISTED ANY MORE: the href is the constant `/`, so the one value that used to be
 * an origin from a deployment is now a character this file writes itself. The TEXT can still be an address a service
 * answered, and it is escaped (`esc`) for exactly that reason.
 */
function phoneRow(email = ""): string {
  // THE ONE ADDRESS THIS ROW CAN NAME WITHOUT BEING TOLD ONE. Root-relative, so it is the origin the document was
  // served from - the servers page - whatever deployment that is.
  const known = email.trim();
  // **AND IT LEADS WITH A MARK LIKE THE TWO ROWS UNDER IT** (the owner, 2026-12-02). Until today this row was the
  // drawer's only one with a mark in front of its words - the machine's phone - so the column read as one row that
  // had something and two that did not. The phone is the fact a phone is looking for (this is the machine, and this
  // is where your account is), it is the SAME DRAWING as the machine's own row (`./row_icons.ts`), and it takes this
  // row's ink rather than a state's: on a phone the page arriving IS the proof the machine can be reached, so there
  // is no state here to paint (`phoneRow`'s own argument, above).
  return '<a id="acctgo" class="open acctgo" href="/">' +
    '<span id="acctmail" class="rowtext acctmail">' + PHONE_MARK +
    (known === "" ? "account" : esc(known)) + "</span></a>";
}

/**
 * `& < > " '` - the five characters that turn a value into markup.
 *
 * IT ARRIVES WITH THE ADDRESS (2026-11-27): until then this file wrote no value it had not written itself, and
 * the cell was filled in the browser (`textContent`, which is not markup). Now the text can be an address the
 * account service answered, so it is ESCAPED rather than trusted - the same rule the `href` above follows, and
 * for the same reason: what comes back from a service is data, and this line is where data becomes a document.
 */
function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}
