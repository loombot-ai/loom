// THE ACCOUNT, AS THE PANEL STATES IT: one line under the grant sentence saying whether this machine is
// signed in and whether remote access is on, with the one control that changes it. THE CONTROL IS A FORM,
// POSTED, and nothing here fetches: a press is answered by a 303, so the home page needs no script of its own
// to sign in or out -- the shape the account service's own pages already use.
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
   * This machine holds an account FOR THE ACTIVE STACK: the file named for the origin the environment
   * names (`~/.loom/accounts/<stack>.json`) reads back as one (`loomd/account.ts`).
   */
  readonly signedIn: boolean;
  /** The 32-hex id the relay derives from this machine's key, when there is one to name. */
  readonly deviceId?: string;
  /** Whether the relay is dialing right now -- the other half of "remote access" (`loomd/serve.ts`'s box). */
  readonly relayOn: boolean;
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
 * THE SENTENCE IS THE RELAY'S OWN, in the panel's voice. With no usable lease the relay logs that it "will
 * refuse it until one is issued" (`relay.ts` `startRelay`); the half of that a person can act on is the act
 * itself -- "sign in to enable remote access" -- and it is the same words whether the lease is absent,
 * expired, or another machine's.
 */
export function accountBlock(view: AccountView | string): string {
  if (typeof view === "string") return view;
  if (!view.signedIn) {
    return [
      '<p class="provnote" id="acctline">sign in to enable remote access</p>',
      '<form method="post" action="/account/signin"><button class="btn" type="submit">Sign in</button></form>',
    ].join("\n");
  }
  // SIGNED IN, AND THE RELAY SAID OUT LOUD AS WELL: a machine can hold a session and have no link (no usable
  // lease, or a relay that refused the dial), and a panel that said only "signed in" would be a promise about
  // remote access that nothing keeps.
  return [
    '<p class="provnote" id="acctline">signed in as device <code class="inline">' +
    asDeviceId(view.deviceId ?? "") + "</code> \u00b7 remote access is " +
    (view.relayOn ? "on" : "off") +
    "</p>",
    '<form method="post" action="/account/signout"><button class="btn" type="submit">Sign out</button></form>',
  ].join("\n");
}

/**
 * A DEVICE ID AS MARKUP. It is a value out of a FILE, and a file is text somebody else can write, so it is
 * filtered to the alphabet an id is -- 32 lowercase hex (`relay/admission.ts` derives it) -- rather than
 * escaped: a value that is not an id is not rendered as one.
 */
function asDeviceId(id: string): string {
  return id.replace(/[^0-9a-f]/g, "");
}
