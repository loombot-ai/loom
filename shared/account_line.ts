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
  /**
   * WHICH MACHINE THIS PAGE IS SHOWING, when the page's own server knows it. `loombot` serves its own pages
   * and knows its own hostname, so the HOME page can carry this without a request. A page built ONCE for
   * every machine (`tools/client_build.ts`) leaves it out and the client fills it in - so it is optional,
   * and absent means the sentence keeps the shape it had before this field existed.
   */
  readonly machine?: string | undefined;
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
 * **THE ROW: THE MACHINE, ITS LINK STATE, AND THE DOOR TO THE ACCOUNT** (owner, 2026-10-29).
 *
 * WHAT IT REPLACED, in the owner's own words from the home-screen app:
 *
 *     "这句话很啰嗦：bound to loom on Xiaohus-MacBook-Air.local · account"
 *
 * so the shape is `Xiaohus-MacBook-Air  ●  account` - the machine, the state, the door - and here is what
 * became of every part of the old sentence:
 *
 *   "bound to loom"          GOES. It is a fact about an implementation, and the reader is standing in loom
 *                            on this machine: they pressed Connect a second ago.
 *   "on <machine>"           the machine alone, FIRST, because it is the one fact worth the space - WHICH
 *                            machine this is. `shortHost` keeps the first label: `.local` is DNS a person
 *                            never types. There is no second spelling of a host's human name to follow -
 *                            `/apis/instance`, the device list and the account service's own machine row all
 *                            carry `Deno.hostname()` - so that rule is made here, once, and `client/panel.js`
 *                            imports THIS function for the edge's half.
 *   "· remote access is on"  the DOT, which is this page's idiom for a live thing (`#wheredot` in the top
 *                            row, every session row's `.dot`). A dot says nothing to a screen reader, so it
 *                            carries the words itself: `role="img"` and `aria-label="remote access is on"`,
 *                            with the same words in `title` for a mouse. A hollow dot is OFF, which is the
 *                            same closed/on distinction the session rows already draw.
 *   ": u_2effbade…"          NOT on the row: an opaque id is not a human fact, and the door beside it goes
 *                            to the page where that identity is managed. It is not LOST - the whole old
 *                            sentence, filtered, is the row's `title`.
 *   "· account"              the door: ONE plain `<a href>`, same tab. A navigation out of the panel and not
 *                            a fetch, which is exactly what a home-screen app owes a person: it has no
 *                            address bar and no back gesture, so the page has to offer the way out itself.
 *
 * ONE ROW AT 390, and that is a measurement rather than a hope: the old sentence wrapped to 36px at 390x844
 * and this is 18px, on the same page, taken by `test/browser-test/account_link.ts`. The CSS makes it true
 * (`web_shell_css.ts` `#panel #account .acctrow`): flex, `white-space:nowrap`, and the host ellipsizing, so
 * a long machine name can neither wrap the row nor push the door off the column.
 *
 * `account` AND `machine` COME FROM OUTSIDE (a signed lease, a hostname) AND ARE FILTERED, not escaped, so
 * neither can put a character into the markup the filter does not allow - and that is also why the title
 * attribute needs no escaping rule of its own.
 */
export function accountLine(o: {
  /** The account this machine is bound to, out of the lease. Absent means none is known. */
  account?: string | null;
  /** This machine, as the server or `/apis/instance` names it. Absent means not known yet. */
  machine?: string | null;
  /** Whether this machine holds a binding at all. A row on a machine with none says so rather than "bound". */
  signedIn: boolean;
  /** Whether the relay is up: the dot's state, and the one thing a phone came to read. */
  relayOn: boolean;
  /** The tunnel's own state when the caller knows it (`RelayLinkView`). Absent falls back to `relayOn`. */
  relayLink?: RelayLinkView | null;
  /** Where the account service is (`accountPageHref` fills the path). */
  accountOrigin: string;
}): string {
  const machine = o.machine === null || o.machine === undefined ? "" : asMachine(o.machine);
  const account = o.account === null || o.account === undefined ? "" : asAccount(o.account);
  // THREE WAYS A TUNNEL CAN BE, in the words a person reads: on, trying with the instant it began, or off. The
  // dot carries them the way this row has always carried them - its colour and its own accessible name - because
  // the row is ONE line at 390 px and the words have always lived in `title`/`aria-label` rather than in the
  // text (`#panel #account .acctrow` is `nowrap`, measured by `test/browser-test/account_link.ts`).
  const tunnel = o.relayLink ?? null;
  const state = tunnel === null
    ? (o.relayOn ? "remote access is on" : "remote access is off")
    : tunnel.state === "connected"
    ? "remote access is on"
    : tunnel.state === "reconnecting"
    ? "remote access is reconnecting since " + hhmm(tunnel.since)
    : "remote access is off";
  const dot = tunnel === null
    ? (o.relayOn ? "idle" : "closed")
    : tunnel.state === "connected"
    ? "idle"
    : tunnel.state === "reconnecting"
    ? "opening"
    : "closed";
  // THE OLD SENTENCE, WORD FOR WORD, IN THE TOOLTIP: nothing a person could read before is gone, it is off
  // the row. On the edge's document it is written without the machine, which the page fills in later.
  // "BOUND" IS THE MACHINE'S FACT, NOT A FILLER WORD: a machine with no binding says "not bound", because the
  // tooltip is the one place the old sentence still lives and it must not lie there either.
  const title =
    (o.signedIn ? "bound to loom" + (account === "" ? "" : ": " + account) : "not bound to loom") +
    (machine === "" ? "" : " on " + machine) + " \u00b7 " + state;
  return '\u003cp class="acctrow" id="acctline" title="' + title + '">' +
    // THE HOST IS A SPAN THE SERVER MAY LEAVE EMPTY: loombot draws it (it knows its own hostname) and the
    // edge's document is built once for every machine, so `client/panel.js` fills it from `/apis/instance`.
    '<span class="accthost">' + shortHost(machine) + "</span>" +
    '<span class="dot ' + dot + '" role="img" aria-label="' + state +
    '"></span>' +
    '<a class="acctlink" href="' + accountPageHref(o.accountOrigin) +
    '" title="your account page: devices, notifications, sign out">account</a>' +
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
 * A HOST AS A PERSON READS IT: the first label, because the rest is DNS. `Xiaohus-MacBook-Air.local` is a
 * name nobody types, and `.local` is not a fact about the machine - it is a fact about the resolver.
 *
 * AN ADDRESS IS NOT A NAME and is left whole: `10.0.0.4` has no domain to drop and its first label is `10`.
 */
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

export function shortHost(name: string): string {
  const whole = name.trim();
  if (/^\d+(?:\.\d+){3}$/.test(whole)) return whole;
  const dot = whole.indexOf(".");
  return dot <= 0 ? whole : whole.slice(0, dot);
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
 * AND THE ROW IS THE SAME ROW IN EVERY STATE (2026-10-29): signed out it is the machine, a hollow dot and the
 * door, with the Bind form under it on the machine. The sentence that used to stand there - "bind to enable
 * remote access" - was the same verbosity the owner struck from the bound one, and the form's own label
 * ("Bind to loom") already names the act.
 */
export function accountBlock(
  view: AccountView | string,
  onRelay = false,
  accountOrigin = "",
): string {
  if (typeof view === "string") return view;
  const row = accountLine({
    account: view.account ?? null,
    machine: view.machine ?? null,
    signedIn: view.signedIn === true,
    // A SIGNED-OUT MACHINE HAS NO LINK, so the dot is hollow and says so: "remote access is off" is true of
    // a machine with no binding, and it is the question a person reading this row is asking.
    relayOn: view.signedIn === true && view.relayOn === true,
    // A SIGNED-OUT MACHINE HAS NO LINK AT ALL, so its state is OFF whatever the box thinks it is trying.
    relayLink: view.signedIn === true ? view.relayLink ?? null : null,
    accountOrigin,
  });
  if (onRelay) return row;
  const form = view.signedIn
    ? '<form method="post" action="/apis/account/unbind"><button class="btn" type="submit">Unbind</button></form>'
    : '<form method="post" action="/apis/account/bind"><button class="btn" type="submit">Bind to loom</button></form>';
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
/**
 * A MACHINE NAME AS TEXT, and it needs its OWN alphabet rather than the account's: a hostname may carry
 * `-`, `_` and `.` (the account's filter drops `_`), and it may be a name with spaces in it, which this
 * collapses rather than drops. THE CAP IS THE SAME 64 THE ACCOUNT SERVICE STORES IT AT (`flow.ts`
 * truncates `name=` there), so the two ends cannot disagree about how long a name is.
 *
 * IT IS STILL FILTERED AND NOT ESCAPED: `Deno.hostname()` decides these bytes, but a lease field is a
 * value out of a statement somebody else signed and nothing here trusts it as markup.
 */
function asMachine(machine: string): string {
  return machine.replace(/[^A-Za-z0-9._@+ -]/g, "").slice(0, 64);
}

function asAccount(account: string): string {
  return account.replace(/[^A-Za-z0-9._@+-]/g, "").slice(0, 64);
}
