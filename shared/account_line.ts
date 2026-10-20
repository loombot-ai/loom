// THE ACCOUNT, AS THE PANEL STATES IT: one line in the sidebar saying whether this machine is BOUND to an
// account and whether remote access is on, with the one control that changes it. THE CONTROL IS A FORM,
// POSTED, and nothing here fetches: a press is answered by a 303, so the home page needs no script of its own
// to bind or unbind -- the shape the account service's own pages already use.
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
// same module. The BUILD writes the hole into the sketch (`tools/page_build.ts` through `home_page.ts`) and
// the DAEMON fills it on every request (`page_assets.ts` `servedPage`) -- and `page_assets.ts` may not import
// `home_page.ts`, because the whole authored `PANEL_JS` would come into the daemon with it, which is exactly
// what `page_assets.ts` exists to keep out.
//
// THE STATE IS RENDERED, NOT SCRIPTED. A page that carried both states and a script to choose between them
// would say something untrue until that script ran, and this line is about the one thing a person came here to
// read. So what is served is what is so.
export interface AccountView {
  /**
   * This machine holds an account FOR THE ACTIVE STACK: the workdir's own `<scope>/.loom/account.json` reads
   * back as one only while the origin it carries is the environment's (`loomd/account.ts`). This named
   * `~/.loom/accounts/<stack>.json` until 2026-10-20, a directory nothing has been written to since
   * 2026-10-18.
   */
  readonly signedIn: boolean;
  /**
   * **WHICH ACCOUNT THIS MACHINE IS BOUND TO**, as the account service itself names it -- the `account` field
   * of the device-flow token answer (`POST /device/token`), which is the same id the service signs into every
   * lease it issues (`relay/lease.ts`).
   *
   * ABSENT MEANS NO NAME IS KNOWN, which is not the same as no account: a credential written before this
   * field existed names nobody until the machine is bound again, and the line says "bound to loom" rather
   * than inventing an id to fill the gap.
   */
  readonly account?: string | undefined;
  /** Whether the relay is dialing right now -- the other half of "remote access" (`loomd/serve.ts`'s box). */
  readonly relayOn: boolean;
  /**
   * WHICH MACHINE THIS PAGE IS SHOWING, when the page's own server knows it. `loomd` serves its own pages
   * and knows its own hostname, so the HOME page can carry this without a request. A page built ONCE for
   * every machine (`tools/client_build.ts`) leaves it out and the client fills it in - so it is optional,
   * and absent means the sentence keeps the shape it had before this field existed.
   */
  readonly machine?: string | undefined;
}

/** THE VIEW A CALLER THAT KNOWS NOTHING GETS, and what a one-argument `homePage` renders. */
export const SIGNED_OUT: AccountView = { signedIn: false, relayOn: false };

/**
 * WHERE THE LINE GOES IN THE SKETCH. `servedPage` replaces it with the request's own view, exactly as it
 * replaces the home page's directory (`WORKDIR_SLOT`): a skeleton is built ONCE, at build time, and the state
 * of a machine's account is not a fact of the build.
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
 * THE BOUND SENTENCE, AS ONE SOURCE. The build writes it into the edge's document (where no account is
 * known yet - the reader has one, the BUILD does not) and the client rewrites the same line with the
 * account it is holding (2026-10-17). One function, so the two spellings cannot drift.
 *
 * `account` IS A VALUE OUT OF A SIGNED LEASE AND IS FILTERED, not escaped - see `asAccount`. An account
 * that is not one renders as nothing rather than as markup.
 */
export function boundLine(
  account: string | null,
  machine: string | null = null,
  relayOn = true,
): string {
  const who = account === null || account === "" ? "loom" : asAccount(account);
  // THE MACHINE IS IN THE SENTENCE ONLY WHEN IT IS KNOWN. A client asks its machine for this (the
  // `/apis/instance` route) and a page that has not asked yet, or is talking to a loomd that does not
  // answer, still gets the account - the sentence is about the binding and the machine is a detail of it.
  const on = machine === null || machine === "" ? "" : " on " + asMachine(machine);
  return '\u003cp class="provnote" id="acctline">bound to ' + who + on +
    " \u00b7 remote access is " + (relayOn ? "on" : "off") + "\u003c/p>";
}

export function accountBlock(view: AccountView | string, onRelay = false): string {
  if (typeof view === "string") return view;
  if (!view.signedIn) {
    // A PHONE IS NOT OFFERED A BIND EITHER: the same reason as the unbind below - a phone holds no
    // credential that could authorise it, and the account page is where a person binds a machine.
    if (onRelay) return '<p class="provnote" id="acctline">bind to enable remote access</p>';
    return [
      '<p class="provnote" id="acctline">bind to enable remote access</p>',
      '<form method="post" action="/apis/account/bind"><button class="btn" type="submit">Bind to loom</button></form>',
    ].join("\n");
  }
  // BOUND, AND THE RELAY SAID OUT LOUD AS WELL: a machine can hold a binding and have no link (no usable
  // lease, or a relay that refused the dial), and a panel that said only "bound" would be a promise about
  // remote access that nothing keeps.
  // A PHONE GETS THE FACT AND NOT THE CONTROL. The sentence stays - it is how a person sees that remote
  // access is on - and the form does not, because nothing a phone can send would authorise it.
  if (onRelay) return boundLine(view.account ?? null, view.machine ?? null, view.relayOn);
  return [
    '<p class="provnote" id="acctline">bound to loom' +
    (view.account === undefined || view.account === "" ? "" : ": " + asAccount(view.account)) +
    " \u00b7 remote access is " + (view.relayOn ? "on" : "off") +
    "</p>",
    '<form method="post" action="/apis/account/unbind"><button class="btn" type="submit">Unbind</button></form>',
  ].join("\n");
}

/**
 * AN ACCOUNT AS MARKUP. It is a value out of a FILE, and out of a statement the account service signed -- so it
 * is FILTERED to the alphabet an account has rather than escaped: a value that is not an account is not
 * rendered as one. (The device id this line used to print was filtered the same way, by the `asDeviceId` this
 * replaces.) THE ALPHABET COVERS BOTH SHAPES THIS VALUE CAN TAKE: the
 * `u_`-and-hex id the service mints today (`account` `db.ts` `newUserId`) and the address it may name an
 * account by later. Not one character of markup survives the filter, and the cap is there because a lease is
 * a statement somebody else signs and nothing promises how long its fields are.
 */
/**
 * A MACHINE NAME AS MARKUP, and it needs its OWN alphabet rather than the account's: a hostname may carry
 * `-`, `_` and `.` (the account's filter drops `_`), and it may be a name with spaces in it, which this
 * collapses rather than drops. THE CAP IS THE SAME 64 THE ACCOUNT SERVICE STORES IT AT (`flow.ts`
 * truncates `name=` there), so the two ends cannot disagree about how long a name is.
 *
 * IT IS STILL FILTERED AND NOT ESCAPED: `Deno.hostname()` decides these bytes, but a lease field is a
 * value out of a statement somebody else signed and nothing here trusts it as markup.
 */
function asMachine(machine: string): string {
  return '\u003ccode class="inline">' + machine.replace(/[^A-Za-z0-9._@+ -]/g, "").slice(0, 64) +
    "\u003c/code>";
}

function asAccount(account: string): string {
  return '<code class="inline">' + account.replace(/[^A-Za-z0-9._@+-]/g, "").slice(0, 64) +
    "</code>";
}
