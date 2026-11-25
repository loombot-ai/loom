// THE ACCOUNT, AS THE PANEL STATES IT: one line in the sidebar saying whether this machine is BOUND to an
// account and whether remote access is on, with the one control that changes it. THE CONTROL IS A FORM,
// POSTED, and nothing here fetches: a press is answered by a 303, so no page needs a script of its own to
// bind or unbind -- the shape the account service's own pages already use.
//
// **BIND, NOT "SIGN IN"** (Xiaohu, 2026-10-15). The button posts to `/apis/account/bind` and its job IS "ask for a
// device code and add this machine to the account", so Bind is the truthful word: signing IN happens in a
// browser, on the account's own page, and what happens from here is a machine being added to an account.
//
// **AND SIGN OUT IS NOT ON THIS LINE ANY MORE**, for the reason the same conversation settled: THE SESSION IS
// PER USER. The lease the account signs is for the ACCOUNT, so a sign-out from one workspace would end every
// workspace of that person - an account-level act, and it already lives on the account's page ("Sign out" /
// "Sign out of every browser"). What is left here is the fact that IS per workspace: this machine's binding,
// which Unbind removes.
//
// ITS OWN SMALL MODULE, for the reason `page_boot.ts` is one: BOTH SIDES need it, and they may not be the
// same module. The BUILD writes the hole into the sketch (`shared/web_page_html.ts`, through
// `tools/page_build.ts`) and the DAEMON fills it on every request (`page_assets.ts` `servedPage`) -- and
// `page_assets.ts` may not import the authoring module, because the whole authored `PANEL_JS` would come into
// the daemon with it, which is exactly what `page_assets.ts` exists to keep out.
//
// THE STATE IS RENDERED, NOT SCRIPTED. A page that carried both states and a script to choose between them
// would say something untrue until that script ran, and this line is about the one thing a person came here to
// read. So what is served is what is so.
import { PHONE_SVG } from "./phone_icon.ts";
import { SEAM } from "../relay/seam.generated.ts";

/** The account's page, as the seam spells it (`relay/seam.ts` `ACCOUNT_PAGE_PATH`). */
export interface AccountView {
  /**
   * This machine holds an account FOR THE ACTIVE STACK: the workdir's own `<scope>/.loom/account.json` reads
   * back as one only while the origin it carries is the environment's (`loombot/account.ts`). This named
   * `~/.loom/accounts/<stack>.json` until 2026-10-20, a directory nothing has been written to since
   * 2026-10-18.
   */
  readonly signedIn: boolean;
  /**
   * **WHICH ACCOUNT THIS MACHINE IS BOUND TO**, as the account service itself names it -- the `account` field
   * of the device-flow token answer (`POST /apis/device/token`), which is the same id the service signs into every
   * lease it issues (`relay/lease.ts`).
   *
   * ABSENT MEANS NO NAME IS KNOWN, which is not the same as no account: a credential written before this
   * field existed names nobody until the machine is bound again, and the line says "bound to loom" rather
   * than inventing an id to fill the gap.
   */
  readonly account?: string | undefined;
  /** Whether the relay is dialing right now -- the other half of "remote access" (`loombot/serve.ts`'s box). */
  readonly relayOn: boolean;
  /**
   * THE TUNNEL'S OWN STATE, AND SINCE WHEN (2026-11-06), when the caller knows it. Absent means "not known", and
   * `relayOn` is then the whole answer, exactly as it was before this field existed.
   *
   * WHY IT EXISTS: a link that is reconnecting and a link that has given up both drew as "off", and the person
   * looking at that row was the person who then restarted loombot by hand. Three words are enough to tell them
   * apart, and the instant is what makes "reconnecting" a claim rather than a hope.
   */
  readonly relayLink?: RelayLinkView | undefined;
}

/**
 * A TUNNEL AS A PANEL STATES IT: three words and an instant.
 *
 * THEY ARE THE PANEL'S WORDS AND NOT THE LINK'S STATES (`relay/protocol.ts` `ConnectionState`), because this
 * module is rendered by the edge's built document too and may not drag the wire into a browser bundle: the
 * mapping from `idle|dialing|live|waiting|stopped` to these three lives in `loombot/serve.ts`, which is the one
 * place that knows both.
 */
export interface RelayLinkView {
  readonly state: "connected" | "reconnecting" | "off";
  /** Epoch milliseconds the state began at. Rendered as a local HH:MM. */
  readonly since: number;
  /**
   * WHY THIS MACHINE CANNOT DIAL AT ALL, when it has a relay section and no link (2026-11-11).
   *
   * IT IS THE DAEMON'S OWN SENTENCE (`loombot/relay.ts` `startRelay` writes it once, `serve.ts` keeps it), so
   * a caller that only reads `state` is no worse off: `off` is still the word, and this is the reason beside
   * it. It exists because a machine in that state and a machine with no relay at all both answered "no
   * link", and the person whose phone said the machine was not connected had no way to tell which.
   */
  readonly why?: string | undefined;
}

/** THE VIEW A CALLER THAT KNOWS NOTHING GETS, and what a one-argument `homePage` renders. */
export const SIGNED_OUT: AccountView = { signedIn: false, relayOn: false };

/**
 * WHERE THE LINE GOES IN THE SKETCH. `servedPage` replaces it with the request's own view: a skeleton is
 * built ONCE, at build time, and the state of a machine's account is not a fact of the build.
 */
export const ACCOUNT_SLOT = "\u0000account\u0000";

/**
 * THE LINE ITSELF. `view` is a view, or the one hole above (`ACCOUNT_SLOT`) for the build to write -- which is
 * why a STRING is accepted at all: a parameter that could only be a view could not say "this is not known
 * yet", and the sketch would have to carry an invented account.
 *
 * UNSIGNED: the relay's own sentence, twice removed. With no usable lease the relay logs that it "will refuse
 * it until one is issued" (`relay.ts` `startRelay`); the half of that a person can act on is the act itself --
 * "bind to enable remote access" -- and it is the same words whether the lease is absent, expired, or another
 * machine's.
 */
/**
 * THE ACCOUNT LINE, AND WHETHER THE MACHINE'S OWN CONTROLS BELONG ON IT.
 *
 * `onRelay` IS TRUE WHEN THIS REQUEST CAME DOWN THIS MACHINE'S RELAY LINK, which makes the reader a PHONE -
 * and a phone must not be shown the Bind/Unbind form. `loom-hq/apps/loom-relay/remote.ts` already argues why, in the
 * words it was written in: a phone holds neither credential that could authorise an unbind (the account
 * session, or this machine's own key), so the button would be "an action offered on a premise this Worker
 * cannot check". Measured 2026-10-16: the owner's phone showed Unbind, because this line drew it for every
 * signed-in request without asking who was reading. The machine unbinds; a phone closes the page.
 */
/**
 * **THE ROW: THE STATE, AND THE DOOR TO THE ACCOUNT** (owner's ruling, 2026-11-09, card `t20261109-232902-a23b`).
 *
 * WHAT IT REPLACED FIRST, in the owner's own words from the home-screen app:
 *
 *     "这句话很啰嗦：bound to loom on Xiaohus-MacBook-Air.local · account"
 *
 * whose answer was `Xiaohus-MacBook-Air  ●  account` - the machine, the state, the door. **AND THEN THE MACHINE
 * LEFT THE ROW, because what it held was an id nobody can act on**: on the owner's machine the hostname is a
 * container's twelve hex characters (`c0c7db018bed`), so the row printed a `device id` in the one place a
 * sentence belongs - `bind to loom is too vague on what it is ... this gives user an idea what it is`. The shape
 * is `reachable from another device  ●  account` now, and here is what became of every part:
 *
 *   "bound to loom"          GOES. It is a fact about an implementation, and the reader is standing in loom
 *                            on this machine: they pressed a press a second ago.
 *   "on <machine>"           GONE FROM THE ROW AND FROM THE TOOLTIP. WHICH machine it is, the person reading is
 *                            looking at; WHAT ACCOUNT it belongs to is the fact they came for, and that is the
 *                            door beside it. A row that named the machine could only ever name it by the one id
 *                            its owner cannot use - a hostname is a container id as often as it is a name.
 *   "· remote access is on"  THE STATE, IN WORDS, in the place the machine's name used to hold: `reachable from
 *                            another device`, `reconnecting since 12:04`, or `not reachable from another
 *                            device`. The SAME THREE ANSWERS the DOT's colours have carried since 2026-10-15, so
 *                            the dot stays as the page's idiom for a live thing (`#wheredot` in the top row,
 *                            every session row's `.dot`) - and it is `aria-hidden` now, because a sentence says
 *                            the fact and a screen reader should hear it once rather than twice.
 *   ": u_2effbade…"          NOT on the row: an opaque id is not a human fact, and the door beside it goes
 *                            to the page where that identity is managed. It is not LOST - it is the row's
 *                            `title`, with the binding and without the machine.
 *   "· account"              the door: ONE plain `<a href>`, same tab. A navigation out of the panel and not
 *                            a fetch, which is exactly what a home-screen app owes a person: it has no
 *                            address bar and no back gesture, so the page has to offer the way out itself.
 *
 * ONE ROW AT 390, and that is a measurement rather than a hope: the old sentence wrapped to 36px at 390x844
 * and this is 18px, on the same page, taken by `test/browser-test/account_link.ts`. The CSS makes it true
 * (`web_shell_css.ts` `#panel #account .acctrow`): flex, `white-space:nowrap`, and the state word ellipsizing,
 * so a long state can neither wrap the row nor push the door off the column.
 *
 * `account` COMES FROM OUTSIDE (a signed lease) AND IS FILTERED, not escaped, so it cannot put a character into
 * the markup the filter does not allow - and that is also why the title attribute needs no escaping rule of its
 * own.
 */
export function accountLine(o: {
  /** The account this machine is bound to, out of the lease. Absent means none is known. */
  account?: string | null;
  /** Whether this machine holds a binding at all. A row on a machine with none says so rather than "bound". */
  signedIn: boolean;
  /** Whether the relay is up: the dot's state, and the one thing a phone came to read. */
  relayOn: boolean;
  /** The tunnel's own state when the caller knows it (`RelayLinkView`). Absent falls back to `relayOn`. */
  relayLink?: RelayLinkView | null;
  /** Where the account service is (`accountPageHref` fills the path). */
  accountOrigin: string;
}): string {
  const account = o.account === null || o.account === undefined ? "" : asAccount(o.account);
  // THREE WAYS A LINK CAN BE, in the words a person acts on (owner's ruling, 2026-11-09, card
  // `t20261109-232902-a23b`): reachable from another device, trying since the instant it began, or not
  // reachable. THEY ARE THE SAME THREE ANSWERS THE DOT'S COLOURS HAVE ALWAYS CARRIED - its class is still
  // `idle`/`opening`/`closed` - but the words are the row's own TEXT now, in the place the machine's name
  // used to hold, and they are the sentence a person reads once a press has changed the answer.
  const tunnel = o.relayLink ?? null;
  const reachable = tunnel === null ? o.relayOn : tunnel.state === "connected";
  const trying = !reachable && tunnel !== null && tunnel.state === "reconnecting";
  // `words` WAS HERE - the three sentences about reachability. DELETED BY THE OWNER'S TWO WORDS (2026-11-09):
  // the row says `online`/`offline`, and the instant a trying link began lives in the tooltip (`title` below).
  const dot = reachable ? "idle" : trying ? "opening" : "closed";
  // THE MACHINE'S NAME IS NOT ON THIS ROW, and the reason is the ruling's own: what stood there was an id
  // nobody can act on (`c0c7db018bed` - a container's hostname - on the owner's machine). WHICH machine this
  // is, the person is looking at it; WHICH ACCOUNT it belongs to is the fact they came for, and that is the
  // door. The tooltip keeps the binding and the account id (an opaque id is not a sentence, and a `title` is
  // not one either), and "BOUND" stays the machine's fact there rather than a filler word: a machine with
  // no binding says "not bound", so the tooltip cannot lie where the row no longer speaks.
  // THE TOOLTIP KEEPS WHAT THE TWO WORDS CANNOT: the binding, the account id, and - when the link is trying - the
  // instant it began, which is the one fact that tells a link that is working at it from one that is stuck.
  const bound = o.signedIn
    ? "bound to loom" + (account === "" ? "" : ": " + account)
    : "not bound to loom";
  const title = trying ? bound + " - reconnecting since " + hhmm(tunnel.since) : bound;
  // **ONE STATUS LINE, ONE BUTTON LINE** (the owner, 2026-11-09, on a screenshot of this block: `还有侧边栏UI，我觉得
  // 可以保留这个格式 loombot online/offline 绿点灰点. 其中loombot是一个到loombot账户页的连接。下面显示按钮enable
  // remote access. 或者bind后显示 disable remote access。都带手机图标。这样格式统一`). So the row is
  // `<a>loombot</a> online` with a green dot, or `offline` with a grey one, and the press under it says what it
  // would DO - enable or disable remote access - in the same shape in every state.
  //
  // THE THREE DOT CLASSES STAY (`idle`/`opening`/`closed`): a link that is trying is not the same as one that is
  // off, and only the colour can say it without a second sentence. The words are the owner's two.
  // **THE THREE STATES, AND THEY ARE THE OWNER'S (2026-11-24).** What used to be here was one row and one
  // button in two states, and the two things it could not say are the two this change is about:
  //
  //   1. NOT SIGNED IN          an INVITATION. This is the app's only entry point into growth, so it does not
  //                             read as "off": a machine with no account has not lost anything, it has
  //                             something to gain, and the words are about what a person GETS.
  //   2. SIGNED IN, REACHABLE   `loom online` with the live dot, and `Disable remote access`.
  //   3. SIGNED IN, NOT         `loom offline`, and a press that turns it back on. It used to draw `Disable
  //      REACHABLE              remote access` here - the ONE press that cannot help a machine nobody can
  //                             reach - because the button was chosen by `signedIn` alone.
  if (!o.signedIn) {
    // THE INVITATION, AND NO DOT. A dot is the page's idiom for a LINK, and there is no link on a machine
    // that has never been bound: a hollow one beside an invitation reads as a fault.
    //
    // THE WORDS ARE THE ACCOUNT PAGE'S, WHICH IS THE OTHER HALF OF THIS FLOW: it tells a person
    // "Pairing starts on the server itself: open its panel there and press Use from another device"
    // (`apps/shared/ui/servers_card.ts`), so the press here is spelled THE SAME WAY - what the account page
    // tells them to look for is what they find. What the sentence above it adds is what they GET, which is
    // the half the account page cannot say: `Reach this machine from your phone.` is the account page's own
    // phrase ("reaching this server from another device") in the panel's two nouns.
    return '\u003cp class="acctrow" id="acctline">' +
      '<a class="acctlink" href="' + accountPageHref(o.accountOrigin) +
      '" title="your account page">loom</a> ' +
      '<span class="acctstate">on your phone</span>' +
      "\u003c/p>\n" +
      '\u003cp class="acctget">Reach this machine from your phone.</p>';
  }
  return '\u003cp class="acctrow" id="acctline" title="' + title + '">' +
    '<a class="acctlink" href="' + accountPageHref(o.accountOrigin) +
    '" title="your account page: devices, notifications, sign out">loom</a> ' +
    '<span class="acctstate">' + (reachable ? "online" : "offline") + "</span>" +
    '<span class="dot ' + dot + '" aria-hidden="true"></span>' +
    "\u003c/p>";
}

/**
 * THE ACCOUNT PAGE'S ADDRESS, from the origin and nothing else: the one place either home knows where the
 * account service is (`loombot/account.ts` `accountOrigin` on the machine, the document's `LOOM_ACCOUNT_ORIGIN`
 * line on the edge), with its trailing slashes counted once rather than twice. An origin nobody supplied
 * leaves the href root-relative - `/account`, which is precise for a page served FROM the account's own
 * origin and is the same answer the settings sheet's traces link gives (`settings_view.ts`).
 */
export function accountPageHref(origin: string | undefined): string {
  return (origin ?? "").trim().replace(/\/+$/, "") + SEAM.ACCOUNT_PAGE_PATH;
}

/**
 * AN INSTANT AS A CLOCK TIME, "12:04", in the timezone of the machine that rendered the row - which is this
 * machine's, because the row is rendered per request by the daemon that owns the link. A date is not printed: the
 * only states this is used for are ones a link is in for minutes, and a state that has lasted since yesterday is a
 * state a person reads the log for.
 */
export function hhmm(at: number): string {
  const when = new Date(at);
  if (Number.isNaN(when.getTime())) return "?";
  return String(when.getHours()).padStart(2, "0") + ":" +
    String(when.getMinutes()).padStart(2, "0");
}

/**
 * THE BLOCK: the row, and the one control that changes this machine's binding where the reader may press it.
 *
 * `onRelay` IS TRUE WHEN THIS REQUEST CAME DOWN THIS MACHINE'S RELAY LINK, which makes the reader a PHONE -
 * and a phone must not be shown Bind or Unbind. `loom-hq/apps/loom-relay/remote.ts` argues why in the words
 * it was written in: a phone holds neither credential that could authorise one (the account session, or this
 * machine's own key), so the button would be "an action offered on a premise this Worker cannot check".
 * Measured 2026-10-16: the owner's phone showed Unbind, because this line drew it for every signed-in
 * request without asking who was reading. The machine unbinds; a phone closes the page.
 *
 * AND THE ROW IS THE SAME ROW IN EVERY STATE (2026-10-29): signed out it says the machine is not reachable from
 * another device, and the door is beside it, with the one form under it on the machine. The sentence that used to
 * stand there - "bind to enable remote access" - was the same verbosity the owner struck from the bound one, and
 * the form's own label names the act: `Use from another device`, which is what the press gives them.
 */
export function accountBlock(
  view: AccountView | string,
  onRelay = false,
  accountOrigin = "",
): string {
  if (typeof view === "string") return view;
  const row = accountLine({
    account: view.account ?? null,
    signedIn: view.signedIn === true,
    // A SIGNED-OUT MACHINE HAS NO LINK, so the dot is hollow and says so: "remote access is off" is true of
    // a machine with no binding, and it is the question a person reading this row is asking.
    relayOn: view.signedIn === true && view.relayOn === true,
    // A SIGNED-OUT MACHINE HAS NO LINK AT ALL, so its state is OFF whatever the box thinks it is trying.
    relayLink: view.signedIn === true ? view.relayLink ?? null : null,
    accountOrigin,
  });
  // **THE PRESS UNDER THE STATUS LINE, ONE SHAPE IN EVERY STATE** (same ruling): `Enable remote access` on a
  // machine with no binding, `Disable remote access` on one that has it. Both carry the phone glyph - the same
  // drawing the account page's empty-machines sentence uses (`./phone_icon.ts`, copied from
  // `loom-hq/apps/shared/ui/phone.ts`) - so one idea is not drawn twice.
  const press = (action: string, label: string) =>
    '<form method="post" action="' + action + '"><button class="btn" type="submit">' +
    PHONE_SVG + label + "</button></form>";
  if (onRelay) return row;
  // **ONE PRESS PER STATE, AND THE THIRD ONE IS NEW** (2026-11-24). The press used to be chosen by
  // `signedIn` alone, so a machine that WAS bound and had lost its link offered `Disable remote access` -
  // the one press that cannot help a machine nobody can reach. `Enable remote access` on this state calls
  // `/apis/account/relay`, which re-reads the lease and dials again (`loombot/serve.ts` `relayBox.start`):
  // the same thing a sign-in does at the end of a bind, without asking for a second device code.
  //
  // AND THE SIGNED-OUT PRESS IS `Use from another device`, the account page's own words for it
  // (`apps/shared/ui/servers_card.ts`): the account page sends a person here to press exactly this, and two
  // names for one press is how a person concludes they are looking at the wrong button.
  const reachable = view.signedIn === true &&
    (view.relayLink ? view.relayLink.state === "connected" : view.relayOn === true);
  const form = view.signedIn !== true
    ? press("/apis/account/bind", "Use from another device")
    : reachable
    ? press("/apis/account/unbind", "Disable remote access")
    : press("/apis/account/relay", "Enable remote access");
  return row + "\n" + form;
}

/**
 * AN ACCOUNT AS TEXT. It is a value out of a FILE, and out of a statement the account service signed -- so it
 * is FILTERED to the alphabet an account has rather than escaped: a value that is not an account is not
 * rendered as one. (The device id this line used to print was filtered the same way, by the `asDeviceId` this
 * replaces.) THE ALPHABET COVERS BOTH SHAPES THIS VALUE CAN TAKE: the
 * `u_`-and-hex id the service mints today (`account` `db.ts` `newUserId`) and the address it may name an
 * account by later. Not one character of markup survives the filter, and the cap is there because a lease is
 * a statement somebody else signs and nothing promises how long its fields are.
 */

function asAccount(account: string): string {
  return account.replace(/[^A-Za-z0-9._@+-]/g, "").slice(0, 64);
}
