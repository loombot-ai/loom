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
//   enable    `Enable remote access`, the phone in grey. NOT SIGNED IN, and SIGNED IN WITH NO LIVE LINK - and
//             it is ONE row for both, deliberately. Pressing it does whatever this machine needs (ask for a
//             code and bind, or re-read the lease and dial), and the person never learns which: two rows that
//             differed would tell them, and the difference is the machine's business. The two differ only in
//             their form's `action`, which is invisible.
//   working   `Disable remote access`, the phone in green. The link is live.
//
// Three are the press's own, and belong to the script (`client/panel.js` `acctPress`), because they are about
// a press that is in flight and no server knows about it:
//
//   enabling  `Enabling…`, DISABLED, the phone in grey. A press must answer on the spot or a person presses it
//             three times and does three things.
//   failed    back to `Enable remote access`, with ONE line under it: "Couldn't turn it on. Try again in a
//             moment." Said once, and cleared by the next press - "pressed it and nothing happened" is how a
//             button dies.
//
// **THE WORDS ARE THE SIGNAL and the colour only reinforces them.** Colour alone says nothing to a colour-blind
// person or in sunlight, and the label already names the opposite action; the ink is there for the glance.
//
// THE ROW IS THE `Settings` ROW'S TWIN: it wears the same `class="open"` - one full width, one border, one
// type, one gap - because they are the drawer's two controls and a person reads them as one column. THE FEW
// STYLES THAT ARE INLINE ARE HERE BECAUSE THEY ARE THE ROW'S OWN SHAPE, not the page's: the icon's size and ink
// belong to the state this function is drawing, and the stylesheet is a separate file this change does not own.
//
// THE STATE IS RENDERED, NOT SCRIPTED. What the machine IS, is in the document a request is answered with, and a
// page whose script never runs still says it: the script adds the two states a press creates, and it reads the
// server's own row back to know what a press came to (`acctPress`), so no label is written twice.
import { PHONE_SVG } from "./phone_icon.ts";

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
   * NOTHING ON THE LOCAL ROW PRINTS IT - that row is one press, and an address beside it would be a second thing
   * to read on a control that does one thing - so the phone's row (`phoneRow`) is its only reader today.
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

/** THE TWO PRESSES, and the line a failed press leaves. One copy each, so a test and the script read the same. */
export const ENABLE_LABEL = "Enable remote access";
export const DISABLE_LABEL = "Disable remote access";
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
 * THE PHONE, DRAWN IN THE INK OF THE STATE AND SIZED BY THE TEXT IT SITS BESIDE (the rule `./phone_icon.ts`
 * states: this is one drawing in two repositories, copied rather than redrawn, so it is sized HERE rather than
 * in the file the copy is compared byte for byte).
 */
function phoneIcon(ink: string): string {
  // **THE SLOT IS THE DRAWER'S, NOT THE PHONE'S** (the owner, 2026-11-26): every row of the drawer reserves the same
  // leading cell, and a row with no glyph leaves it EMPTY - which is what makes the words of all three rows start
  // at ONE x. So the phone is only what FILLS the cell here: it takes the cell's height and its ink, and the space
  // between it and the label is the cell's own, named once in the stylesheet (--rowglyph, web_panel_css.ts).
  return '<span class="accticon rowglyph" aria-hidden="true" style="display:block;width:1em;height:1em;' +
    "color:" + ink + '">' +
    PHONE_SVG.replace("<svg ", '<svg style="display:block;width:1em;height:1em" ') +
    "</span>";
}

/**
 * ONE PRESS. `act` is what the SCRIPT must do about it, and `null` means "nothing": a working machine's press
 * is a plain navigation, because disabling needs no answer on the spot - the page it lands on IS the answer.
 *
 * `data-state` IS THE FACT THE SCRIPT READS BACK: it never guesses whether the machine works, it asks the
 * server for this row again and looks (`client/panel.js` `acctPress`).
 */
function press(
  action: string,
  state: "enable" | "working",
  act: "bind" | "dial" | null,
  ink: string,
  label: string,
): string {
  return '<form id="acctline" class="acctpress" method="post" action="' + action + '"' +
    (act === null ? "" : ' data-press="' + act + '"') +
    ' style="width:100%;margin:0"><button id="acctbtn" class="open acctbtn" type="submit" data-state="' +
    state + '" style="line-height:inherit">' + phoneIcon(ink) +
    '<span class="acctlabel">' + label + "</span></button></form>";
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
 * ITS TYPE IS A ROW'S META LINE (--fs-meta, --dim) and its LEFT EDGE is the row's TEXT, not the row's box: the
 * drawer's rows reserve a leading cell (--rowglyph), so the words of all three start at one x and a sentence that
 * started at the box's own edge would read as a fourth inset. The stylesheet holds both halves (.acctwhy).
 */
function unsignedWhy(view: AccountView): string {
  return view.signedIn === true ? "" : '<p id="acctwhy" class="acctwhy">' + UNSIGNED_LINE + "</p>";
}

export function accountLine(view: AccountView): string {
  if (working(view)) return press("/apis/account/unbind", "working", null, INK_ON, DISABLE_LABEL);
  return press(
    view.signedIn === true ? "/apis/account/relay" : "/apis/account/bind",
    "enable",
    view.signedIn === true ? "dial" : "bind",
    INK_OFF,
    ENABLE_LABEL,
  ) +
    unsignedWhy(view) +
    // THE ONE LINE A FAILED PRESS LEAVES, drawn here and hidden: the script unhides it, so the sentence a person
    // reads is in the document before the press that needs it, and no script writes prose.
    '<p id="accterr" class="accterr" hidden style="margin:var(--sp-1) 0 0;font-size:var(--fs-meta);' +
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
 * until one is known, and the press goes to the ACCOUNT PAGE - `<origin>/account`, the server list the phone came
 * from. It leads with no mark, and `phoneRow` below is where that is argued.
 *
 * THE THIRD ARGUMENT IS THE ACCOUNT SERVICE'S ORIGIN, which the phone's row is a link TO: it used to be
 * underscored and unread (the door went with the state words on the local row), and the phone's row is what it is
 * for. `loombot/page_assets.ts` passes nothing (a machine's request is not a phone) and `tools/client_build.ts`
 * passes the origin it built the document for.
 */
export function accountBlock(
  view: AccountView | string,
  onRelay = false,
  accountOrigin = "",
): string {
  if (typeof view === "string") return view;
  // A PHONE'S ROW CARRIES THIS MACHINE'S OWN ANSWER WHEN IT HAS ONE (2026-11-27): the caller read the address
  // off the credential, so it is in the document before any script runs and no request is spent on it.
  if (onRelay) return phoneRow(accountOrigin, view.email ?? "");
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
 * **WHERE IT GOES IS `<origin>/account`, AND NOT `<origin>/`** (the owner, 2026-11-27, from his own screenshot: the
 * press "opens a new session page, not the account page"). The ROOT of the account's origin is not the account:
 * measured 2026-11-27, `https://loombot.ai/` answers 200 with the marketing home page (`<body class="home">`, the
 * `#traits` nav, `loombot™ draft`), while `https://loombot.ai/account` is the account page - `GET /apis/servers`
 * rendered, which is the server list a phone came from. The account SERVICE does 303 `/` -> `/account` (`loom-hq`
 * `apps/loom-account/src/page.ts` `accountHomeRedirect`), but that route is not what a browser reaches: the zone
 * sends `account*` to this service and `/` to the home page. The ORIGIN is the document's own - written by
 * `tools/client_build.ts` (`LOOM_ACCOUNT_ORIGIN`) and rewritten by a deployment that stands beside another account -
 * so the page never has to be told where the account is.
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
 * **NO MARK IN THE GUTTER** (the owner, 2026-11-27: *那个绿点可以去掉或者放后面免得影响其他按钮的对齐*). A dot stood here -
 * green when the link to the machine was up, grey when it was not - and it was WRONG in the one state a phone is
 * ever in: mid-conversation it read grey while the person was using the machine, because what painted it
 * (`whenCarried`) is when the link FIRST answered, not whether it is up now. **On a phone, the page arriving IS the
 * proof that the machine can be reached**: a mark that can disagree with the page it sits on is worse than no mark.
 * The leading CELL stays - an empty span, exactly as `Settings` has - because that is what puts the drawer's three
 * words at one x.
 *
 * THE HREF IS WHITELISTED rather than escaped: it is an origin from `loombot/account.ts` (a build constant), and a
 * character outside a URL's own alphabet is dropped rather than trusted - there is no path from this into markup.
 */
function phoneRow(origin: string, email = ""): string {
  // AN ORIGIN NOBODY SUPPLIED LEAVES THE ROW POINTING AT THE RELAY'S OWN HOME, which is the only address a document
  // like this one can be sure of. Neither build does that - `tools/client_build.ts` passes the origin it was built
  // for, and `loombot/page_assets.ts` never asks for this row at all - so this is a caller that has not said where
  // the account is, and a row that still goes somewhere rather than a broken link.
  const href = (origin === "" ? "/" : origin.replace(/\/+$/, "") + "/account")
    .replace(/[^A-Za-z0-9:/._~-]/g, "");
  // THE MACHINE'S OWN ANSWER IS THE TEXT WHEN THERE IS ONE, and the word `account` is what a document that knows
  // nothing (the edge's build) writes: an empty `email` therefore emits EXACTLY the markup that shipped before
  // 2026-11-27, byte for byte, which is what keeps the edge's committed document from moving with this change.
  const known = email.trim();
  return '<a id="acctgo" class="open acctgo" href="' + href + '">' +
    '<span class="rowglyph" aria-hidden="true"></span>' +
    '<span id="acctmail" class="rowtext acctmail">' +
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
