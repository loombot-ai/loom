// THE SETTINGS VIEW'S MARKUP, IN ONE PLACE, AND THE ONE THING THAT CARRIES IT.
//
// ONE SOURCE, ONE HOME, SINCE 2026-10-23 (card t20261022-t20261023-024629-d583). This file used to argue
// about TWO homes - a PAGE loombot served at /settings and a VIEW the relay client carried in its one
// document - and the difference was one nobody chose: the same machine showed the model two ways depending
// on whether you were sitting at it or reaching it from a phone, and the page cost a document navigation,
// a second bundle and a socket replay to reach a form that the other half of the product already had.
//
// XIAOHU'S CALL: unify DOWN, the sheet wins everywhere. So `/settings` is now the SAME DOCUMENT as `/`
// (loombot/routes.ts answers all four addresses with one page), the model control is an anchor to the
// `#settings` fragment on both homes, and this markup is what opens.
//
// WHAT THE SECTIONS COST, because the markup is in EVERY document whether the sheet is open or not
// (`docs/client-split.md`): the model section, and - on the machine only - the daemon pair and the
// DEVICES, which a phone cannot act on (LOOM_CAPS_DEVICES folds that code out of the relay client's
// bundle, so the edge's document does not carry them). `tests/settings_sheet_test.ts` measures both.
//
// THE COMMENTS BELOW ARE SERVED TO NOBODY: `withoutComments` strips HTML comments from markup as it is
// built (`tools/page_build.ts`), on both paths - loombot's skeleton, and the relay view this build inserts.

// THE MARK IS THE SHARED DRAWING AND NOT A COPY OF IT (2026-10-28): the sheet's header paints the one glyph
// this repository owns, from `shared/brand_icon.ts` - the same module the head's `ICON_LINKS`, the top row's
// control mark and the welcome heading come from. `navMark()` is the form the TOP ROW paints (`menuMark()` is
// that same string inside the list control's `aria-hidden` wrapper), and it keeps `currentColor`, so the mark
// is the colour of the element it sits in - which is what makes it legible in both schemes.
import { navMark } from "./brand_icon.ts";

export const MODEL_SECTION = `<section id="settingsmodels">
<h2>model</h2>
<!-- THE EMPTY STATE, FIRST AND PLAIN: the one thing a person with nothing configured needs to read. The
     script hides it once something resolves. -->
<p id="provempty" class="provnote">No model is configured yet - choose a protocol and a model below, then Save. New sessions use it straight away: there is no restart.</p>
<p id="provwarn" class="provnote bad" hidden></p>
<div id="provnotices"></div>
<!-- **THE CONFIGURED MODELS, AND THIS IS WHAT THE SECTION SHOWS FIRST** once there is something to choose
     between: one row per entry, saying the NAME, the PROTOCOL, the MODEL and the endpoint when it has one,
     MARKING the default one (the entry a new session would run on), and carrying the three things a row can
     do (use it, edit it, remove it). A row says nothing else: the answer carries no key at all, so there is
     none here to leak. -->
<div id="provlistwrap" class="fieldcol">
<p class="provlab">configured models</p>
<div id="provlist" class="provlist"></div>
<button id="provadd" class="provadd btn" type="button" title="Add another model: the form below, saved under its own name">add model</button>
</div>
<!-- **THE LIST'S OWN LINE, AND IT IS OUTSIDE THE FORM ON PURPOSE.** What it says is about the ENTRIES - saved,
     renamed, removed, and which one new sessions run on - so it has to outlive the editor CLOSING, which is
     exactly where a successful save ends up. It used to sit inside the form, on the reasoning that a refusal
     and a 'use this' answer are one kind of fact; the cost was that a save wrote its own confirmation into
     the line that save had just hidden, so a save that worked said nothing at all. -->
<p id="provmsg" class="provnote" role="status"></p>
<!-- **THE FORM, IN THE ORDER THE COUPLING GIVES IT.** The first four fields are what an entry IS - the
     name it is saved under, the protocol it speaks, the model id, and the endpoint that names the service
     - and the fifth is what that service's key is called, which is why it follows the endpoint. Then the
     two numbers. LABELS ARE THE CONFIG KEYS themselves, lowercase, because the only vocabulary anybody has
     to learn is the file's. -->
<!-- **THE FORM IS CLOSED UNTIL SOMEBODY ASKS FOR IT** (Xiaohu, 2026-10-05): the list of configured models
     and 'add model' are what a person arrives at, and the editor is opened by ONE OF THE ROW'S VERBS or by
     'add model' - the 'edit' pattern the file viewer already uses, view first and Save back to view. THE
     HIDDEN ATTRIBUTE is set here AND a CSS line makes it count (PANEL_CSS: .fieldcol is display:flex, and an
     author rule outranks the user agent's own [hidden] one), so the form is closed in the served bytes as well
     as under the script. THE ONE CASE THAT OPENS IT ON ARRIVAL IS A MACHINE WITH NOTHING CONFIGURED, where a
     closed form would make the page a dead end (the script's own reason, provApplyView). -->
<div id="provform" class="fieldcol" hidden>
<div class="fieldrow">
<label class="provlab" for="provname">name</label>
<input id="provname" class="provfield" type="text" autocomplete="off" spellcheck="false" placeholder="the name this entry is saved under">
</div>
<div class="fieldrow">
<!-- NOT a for= attribute: the protocol chips are a div with role=radiogroup and its own
aria-label, and a label may only point at a labelable control - Chrome reports the mismatch as
"Incorrect use of label for=FORM_ELEMENT", and the words become unclickable. -->
<label class="provlab">protocol</label>
<div id="provprotocols" class="provprotocols" role="radiogroup" aria-label="protocol"></div>
</div>
<div class="fieldrow">
<label class="provlab" for="provmodel">model</label>
<input id="provmodel" class="provfield" type="text" autocomplete="off" spellcheck="false" placeholder="the model id this provider is called with">
</div>
<!-- **THE SERVICE, AND WHERE THE VENDOR GOES** (Xiaohu, 2026-10-05): an endpoint is the field a service
     belongs in, and it is the one that DECIDES the field below it - which is why it comes first. **THE
     SUGGESTIONS ARE DATA**: the script fills the menu below from the server's own table (a label, an
     endpoint and the name of the key variable), keyed by the protocol chosen above; choosing a row fills
     THIS box and the keyEnv box, so the endpoint and the variable that goes with it are one answer rather
     than two. TYPING IS UNCHANGED: the menu suggests and never restricts, so any endpoint a person names is
     accepted. -->
<!-- **THE ROW HAS AN ID BECAUSE ONE PROTOCOL DOES NOT HAVE THIS FIELD** (2026-11-06): chatgpt arrives as
     Codex CLI's sign-in rather than as an endpoint and a key, so this row and #provkeys below are SWAPPED
     for #provcodex - one element hidden and one shown, by the same provShow the form already uses. -->
<div id="provurlrow" class="fieldrow">
<label class="provlab" for="provurl">baseUrl</label>
<!-- **THE SUGGESTIONS ARE OUR OWN MENU NOW, AND NOT THE NATIVE DATALIST** (Xiaohu, 2026-10-05: "baseUrl 的下拉菜单
     不见了", and once he saw it, "看到下拉菜单了，不过没对齐"). Nothing was missing, and the position was never
     ours to fix: the native popup is drawn by the OS, no CSS reaches it in any browser, and his screenshot
     showed it sitting over the keyEnv field BESIDE the box it belongs to. So the list is markup here - drawn
     from the same table of services the answer already carries (provDrawServices) - and its geometry is ours:
     left-edged to THIS box and exactly as wide as it (PANEL_CSS .provurlbox / .provservicemenu).
     THE BOX KEEPS A PLAIN TEXT FIELD'S MANNERS, which is the rule that has to survive the change: a suggestion
     is never a restriction, so any endpoint a person types is still what gets saved (nothing here validates the
     box), and the input says what it is to a screen reader - combobox + aria-expanded - because the menu is a
     listbox of options the script owns and not a native control. -->
<div class="provurlbox">
<input id="provurl" class="provfield" type="text" autocomplete="off" spellcheck="false" role="combobox" aria-expanded="false" aria-controls="provservicemenu" aria-autocomplete="list" placeholder="the endpoint this service is called at">
<div id="provservicemenu" class="provservicemenu" role="listbox" aria-label="services" hidden></div>
</div>
</div>
<div id="provkeys" class="fieldrow">
<label class="provlab" for="provenv">keyEnv</label>
<input id="provenv" class="provfield" type="text" autocomplete="off" spellcheck="false" placeholder="the variable that holds the key">
<!-- ONE BOX, AND ONE LINE UNDER IT (Xiaohu, 2026-10-05). The key is a NAME: its value lives in the
     environment of the process that runs a session - never in this file - so there is nothing here to paste,
     nothing to reveal, and no second way of saying where a key comes from. The line says whether a key is set
     and where from, or that none is set yet and which variable to start loombot with; the script fills it from
     the state the route already answers with. -->
<p id="provkeystate" class="provnote"></p>
</div>
<!-- **THE SIGN-IN BLOCK: WHERE baseUrl AND keyEnv WERE, FOR THE ONE PROTOCOL THAT HAS NEITHER**
     (2026-11-06). A ChatGPT plan is not a key and not an endpoint: it is the OAuth token Codex CLI wrote at
     ~/.codex/auth.json, so the two fields above are gone for chatgpt and this row stands in their place.
     THE STATE IS NOT THE PAGE'S TO INVENT: the line is the server's (GET /apis/provider/codex) and the page
     prints it verbatim, as it prints every other sentence this machine writes. THE PRESS IS NOT DRAWN WHERE IT
     COULD DO NOTHING - while signing in, once signed in, and on a machine with no codex to run - so the two
     controls here are one line and one button rather than a form of their own.
     HIDDEN EITHER WAY, IN THE SERVED BYTES: it is the ELSE of the protocol swap, and a block that only ever
     appeared under a script would be a form with no fields at all for a reader whose script did not run. -->
<div id="provcodex" class="fieldrow" hidden>
<p id="provcodexstate" class="provnote" role="status"></p>
<!-- **THE HOW, UNDER THE STATE, AND ONLY WHERE THE STATE LEAVES A QUESTION** (Xiaohu, 2026-11-06):
     "not signed in" says what is true and nothing about what to do with it, and a person reading it does not
     necessarily know that pressing the button opens a browser, or that the line above is where the answer
     lands. So one short line, and on a machine with no codex at all the ONE command that installs it.
     THE WORDS ARE loombot's like every other word in this block (loombot/codex_signin.ts, hintFor), because
     which states get a line is a rule about the five states and the states are the server's; the element is
     empty and hidden until one of them arrives, so there is nothing here to read on ready or expired.
     NO LABEL AND NO GLOSS: it says what a person can do, never how any of this works. -->
<p id="provcodexhint" class="provnote" hidden></p>
<button id="provcodexgo" class="btn" type="button" hidden>Sign in with Codex</button>
</div>
<div class="fieldrow">
<label class="provlab" for="provmaxctx">maxContext</label>
<input id="provmaxctx" class="provfield" type="text" inputmode="numeric" autocomplete="off" spellcheck="false" placeholder="empty uses the default">
</div>
<div class="fieldrow">
<label class="provlab" for="provmaxtok">maxTokens</label>
<input id="provmaxtok" class="provfield" type="text" inputmode="numeric" autocomplete="off" spellcheck="false" placeholder="empty uses the provider's own default (the adapter decides)">
</div>
<!-- BEDROCK HAS NOTHING TO TYPE: this line stands where the key fields were, and Verify asks the
     credential chain itself whether it resolves. -->
<p id="provbedrock" class="provnote" hidden></p>
<!-- **THE FORM'S OWN LINE, AND IT DIES WITH THE FORM.** Two things are said here and nothing else: the
     answer to pressing verify, and a refusal that stops a save before it is sent. It is INSIDE #provform
     because a fact about ONE entry's editor must not outlive it - the answer to a check of A used to be
     read in B's editor, which is this element's whole reason for existing.
     WHERE THE PER-ROW STATE LIVES: the check's answer is drawn here and nowhere else, and the editor it
     belongs to is one number, provCheckTick in client/panel.js - every open, every close and every press
     bumps it, and an answer whose number has moved on is DROPPED rather than drawn (panel.js, provVerify).
     There is no second copy of a result: not in a variable, not on the row, not in the answer's state. -->
<p id="provcheck" class="provnote" role="status" hidden></p>
<!-- **ABANDONING IS A VERB AND NOT AN ESCAPE KEY** (the rename dialog's own rule: a phone has no Escape),
     so cancel is a button beside Save. It sends NOTHING: the entry it was opened from is on disk exactly as
     it was, and a form nobody saved cannot have changed it. Shown only when there is a list to go back to
     (provApplyView): with nothing configured the form IS the page, and a cancel that could only re-open it
     would be a control that appears to do nothing. -->
<div class="actrow">
<button id="provcancel" class="btn" type="button">cancel</button>
<button id="provsave" class="btn" type="button">save</button>
<button id="provverify" class="btn" type="button">verify</button>
</div>
</div>
</section>`;

/**
 * THE MACHINE'S OWN CONTROL, IN A PLACE OF ITS OWN (Xiaohu, 2026-10-05): stopping loombot is a fact about the
 * DAEMON, not about the model and not about any session, so it is neither in the model form nor among the
 * session rows. The line above the button says what pressing it does - filled by the same script that fills
 * the button, in a DEV checkout only, so a release ships an invisible empty pair (stripDevOnly): a
 * release's lifecycle belongs to whatever supervises it.
 * **AND THE PAIR NEEDS A SECTION BECAUSE OF THE MEASURE** (reported by Xiaohu 2026-10-05, and his guess was
 * right): directly in a column it inherited no width at all - the column is set on the sections - so the
 * note, which is white-space:pre-wrap and therefore keeps its long line whole, ran past the column to the
 * viewport's edge. In a named section it is in the column at every width, and PANEL_CSS names this id
 * beside the model's for exactly that reason.
 * IT TAKES THE COLUMN AND NOT THE SEPARATOR: the two elements below are filled by a dev-only script and are
 * an empty, invisible pair in a release, and a rule over nothing is a line with no thing under it.
 */
export const DAEMON_SECTION = `<section id="settingsdaemon">
<p id="provdaemonnote" class="provnote" hidden></p>
<div id="provdaemon" class="provdaemon"></div>
</section>`;

/**
 * **THE DEVICES: WHAT HAS PAIRED WITH THIS MACHINE, AND HOW TO TAKE ONE BACK**
 * (loom-hq/docs/remote-access.md 7.6, built 2026-10-06, asked for by Xiaohu as "build the device panel
 * first"). Until this section existed there was NO WAY to revoke a lost phone anywhere in the product: the
 * pairing half had been live for a day, the design had been on paper since section 7.6, and a phone you
 * could pair was a phone you could never take back except by hand-editing a JSON file.
 *
 * IT IS THE MACHINE'S AND NOT THE PHONE'S (2026-10-19, card t20261019-055724-c662): the relay client's
 * bundle folds this code out entirely (`LOOM_CAPS_DEVICES`), so its document carries none of this markup.
 * A phone cannot revoke the phone it is being read on, and "impossible by construction" beats "hidden".
 *
 * **THE ONE SENTENCE IS NOT A HINT AND IS NOT SCRIPTED**: it is in the served bytes, in the open, above the
 * list it is about (2026-11-06, card t20261106-071225-ebf0 - the fold that used to hold it had gone false).
 * What a person must not get wrong here is what pressing revoke does and does not take away: it signs that
 * browser out, and it does not switch a machine off. So the sentence says it once, in the open, and every
 * confirmation (`devWarningOne`, `devWarningAll`) says it again at the press.
 * THE LIST DRAWS ITSELF ONCE, from GET /apis/devices: unlike the panel's session list this is not re-read
 * on a clock, and unlike the model's state it is not embedded - it changes when somebody acts on this
 * sheet, and the answer to every write here carries the new list so the client cannot draw a list the
 * server does not agree with.
 */
export const DEVICE_SECTION = `<section id="settingsdevices">
<h2>devices</h2>
<!-- HIDDEN IN THE SERVED BYTES, unlike the model's empty state: whether any device has ever paired is only
     known once the fetch answers, and a 'nothing has ever paired' that flashes wrong on a machine with three
     phones is worse than a beat of an empty list. -->
<p id="devempty" class="provnote" hidden></p>
<p id="devwarn" class="provnote bad" hidden></p>
<!-- THE LIST AND ITS ONE VERB, in a column on the shared spacing scale: the label names what the rows are,
     the rows are one device each, and 'revoke all' is the strip under them. It is DISABLED IN THE BYTES and
     enabled by the answer that counts the live devices - a control whose answer is not in yet must not look
     pressable, and with no script at all this sheet cannot revoke anything anyway. -->
<div id="devwrap" class="fieldcol">
<p class="provlab">paired with this machine</p>
<div id="devlist" class="devlist"></div>
<div class="actrow">
<button id="devrevokeall" class="btn devrevokeall" type="button" disabled>revoke all</button>
</div>
</div>
<!-- **ONE SENTENCE, IN THE OPEN, AND THE FOLD IS GONE** (2026-11-06, card t20261106-071225-ebf0, finding F2).
     The fold held a FALSE sentence - "the relay half of remote access is not built yet" - while the relay was
     built, deployed and sold (apps/loom-relay, and the account page's own Open on this browser), so this sheet
     told a paying customer that the thing they bought does not exist. Demoting it is what let it go stale: it
     went behind a <details> on the owner's 2026-10-31 "字太多" complaint, and after that nothing on a screen
     read it again. What survives is the one fact a person pressing revoke must not get wrong, in the open, in
     one sentence - signing out is not switching a machine off, and the way back is a new code.
     THE id="devwhat" STAYS: the served-bytes census (tests/loombot_devices_panel_test.ts, tests/loombot_routes_test.ts)
     counts the ids the request fills, and a token would make this sentence invisible to that census. -->
<p id="devwhat" class="provnote">Revoking signs that browser out. It can pair again with a new code.</p>
<p id="devmsg" class="provnote" role="status"></p>
</section>`;

/**
 * **THE TRACES CONSENT: THE DOOR THIS FEATURE NEVER HAD** (card t20261022-t20261023-042640-be0c).
 *
 * `loom/trace_sink.ts` has carried a compacted segment to the account service on four routes, gated on
 * `<workdir>/.loom/consent.json`, since the trace work landed - and NOTHING in the product wrote that
 * record: no flag, no page, no command. The only writer in the tree was `tools/trace_e2e.ts`, a test, and
 * it writes into a scratch workdir on purpose. So the feature either never ran or a person hand-edited
 * JSON, which is not a door.
 *
 * HERE, AND NOT ON THE ACCOUNT PAGE, because the unit the record has is a WORKDIR: one workdir, one
 * device, one credential, one switch (`loom/providers/config.ts` argues it beside `consentPathOf`). A
 * person with three projects has three switches, which is why the block below NAMES the directory, and a
 * person may consent WITHOUT AN ACCOUNT - what is missing at that point is consent, not identity.
 *
 * THE OTHER HALF IS A DIFFERENT DECISION and this section links to it rather than duplicating it: whether
 * loom may USE what was stored is `apps/loom-account/src/trace_consent.ts`, whose own header says "a user
 * opts in before loom uses them - use is a separate decision from storage". Revoking one does not reach the
 * other, and a person reading "stop using my traces" as "stop storing them" is owed that difference.
 *
 * **THE STATE IS IN THE SERVED BYTES.** The block is RENDERED (`consentState`) rather than left as a hole,
 * for a reason that is a test rather than a taste: `tests/loombot_page_assets_test.ts` compares the ids in
 * what the daemon serves against the ids in the authored page, so the authored page has to carry every
 * element the request fills - a token would make the switch's own ids invisible to that census.
 *
 * THE MACHINE REPLACES THAT WHOLE DEFAULT (`CONSENT_DEFAULT`) PER REQUEST from this workdir's record, read
 * at render time, so a page whose script never runs still says whether uploads are on, since when, and
 * which directory the switch is about. THE EDGE CANNOT: its document is built once and served to every
 * phone, so it keeps this default, which says so rather than guessing - and the script replaces it with the
 * machine's answer down the tunnel.
 *
 * THE SWITCH IS DISABLED IN THE SERVED BYTES in every state, for the reason the devices' own button gives: a
 * control nothing is listening to must not look pressable, and the script is what listens. What a page with
 * no script CAN do is read the state, which is the half that has to be true.
 */
export const CONSENT_DEFAULT = consentState({ state: "unread" });
/** Where the account service is, for the one link this section carries: filled per request on the machine
 * (`loombot/page_assets.ts`) and at build time by the edge (`tools/client_build.ts`), because on the edge it
 * comes from the document (`LOOM_ACCOUNT_ORIGIN`) and on the machine from its account line. Nothing here
 * hard-codes an origin. */
export const CONSENT_ACCOUNT_SLOT = "{{settings-consent-account}}";

/** ONE WORKDIR'S CONSENT RECORD, AS A DOCUMENT CAN STATE IT. */
export interface ConsentView {
  /** `on` and `off` are the record's own two answers. `unreadable` is a record that is ON DISK and will not
   * parse - uploads are then OFF, because the one caller of the reader sends nothing when it throws, so the
   * page must not say "unknown" where the truth is "nothing will be sent". `unread` is a page that has not
   * asked the machine: the edge's built document, and nothing else. */
  state: "on" | "off" | "unreadable" | "unread";
  /** When the consent that turned uploads ON was given, ISO-8601. KEPT THROUGH A REVOKE, which is the whole
   * reason the record outlives the consent: it answers "was this ever on, and since when". */
  at?: string | null;
  /** The workdir this switch governs - named, because a person with three projects has three switches. */
  workdir?: string;
  /** Why a record on disk could not be read (`unreadable` only): the reader's own sentence, which names the
   * file and the field. */
  error?: string;
}

/**
 * WHAT THE SWITCH AND ITS THREE LINES SAY, in one function with one caller per home.
 *
 * IT IS A HOLE FILLED BY A FUNCTION rather than a sentence typed into the template, for `viewState`'s
 * reason: the block has four states, and the machine's render and the edge's default must be the same
 * markup with a different word in it, not two spellings that can drift into disagreeing about .checked.
 */
export function consentState(v: ConsentView): string {
  const at = v.at ?? null;
  const when = at === null ? "" : `<time datetime="${esc(at)}">${esc(at)}</time>`;
  // THE FOURTH THING THE SECTION MUST SAY, and it is a trap rather than a nicety: turning this off stops
  // the sending and DELETES NOTHING. `Sink.delete` is a separate verb in `../trace_upload.ts`, and a revoke
  // that were also a delete would be the silent one.
  const dir = v.workdir
    ? `<p id="consentdir" class="provnote">this workdir: ${esc(v.workdir)}</p>`
    : `<p id="consentdir" class="provnote" hidden></p>`;
  const say = v.state === "on"
    ? "uploading is ON for this workdir: each compacted segment is carried to your account."
    : v.state === "unreadable"
    ? "uploading is OFF for this workdir, because the record that would say otherwise cannot be read - " +
      "and a record this file cannot read exactly sends nothing."
    : v.state === "unread"
    ? "whether uploading is on is a fact about the machine, not about this page: the sheet reads it over " +
      "the link when it opens."
    : at === null
    ? "uploading is OFF for this workdir, and it has never been on - there is no consent record here, and " +
      "a workdir with no record sends nothing."
    : "uploading is OFF for this workdir.";
  const turnedOn = v.state === "on"
    ? `turned on at ${when} - the time the consent was given.`
    : at === null
    ? ""
    : `turned on at ${when} - kept after a revoke on purpose: the record answers "was this ever on, and ` +
      `since when", which deleting it would destroy.`;
  const warn = v.state === "unreadable" ? (v.error ?? "the record could not be read") : "";
  return `<div id="consentstate" class="fieldcol" data-consent="${v.state}">
<label id="consentrow"><input type="checkbox" id="consentbox"${
    v.state === "on" ? " checked" : ""
  } disabled> upload traces from this workdir</label>
${dir}
<p id="consentsay" class="provnote">${say}</p>
<p id="consentat" class="provnote"${turnedOn ? "" : " hidden"}>${turnedOn}</p>
<p id="consentwarn" class="provnote bad"${warn ? "" : " hidden"}>${esc(warn)}</p>
</div>`;
}

/** `& < > " '` - the five characters that turn a path, or a time read out of a file, into markup. */
function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

/**
 * THE SECTION ITSELF: a heading, the state block (the switch, the workdir it governs, whether uploading is
 * on and since when), and - behind ONE summary, since 2026-10-31 - the three paragraphs that explain it: the
 * fact that the switch is PER WORKDIR (still in the served bytes, because getting it wrong is what "I turned
 * it on everywhere" is made of), what turning it off does not do, and the link to the OTHER decision. The
 * switch stays in the open because it is what a person acts on; the explanation is what a person reads once.
 *
 * `class="fieldcol"` is the shared column primitive (SHELL_CSS), so the block's own paragraphs are spaced
 * by the page's scale rather than by a margin invented here - and it is a class the sheet already uses for
 * the model's form and the device list.
 */
export const CONSENT_SECTION = `<section id="settingsconsent" class="fieldcol">
<h2>traces</h2>
${CONSENT_DEFAULT}
<!-- **THREE PARAGRAPHS INTO ONE DISCLOSURE** (the owner, 2026-10-31: "也是字太多，不清晰。"): the switch and
     its state are what a person acts on, so they come first and stay in the open; everything that EXPLAINS
     them is behind a summary that names the facts it holds - the account page's rule (apps/loom-account,
     75286e2), which demotes and never deletes. All three paragraphs are still in the served bytes of BOTH
     documents, which is what tests/consent_door_test.ts reads: it asks the page for "Consent is PER
     WORKDIR", for "deletes nothing already stored" and for the account link, and a closed <details> is still
     bytes in the answer. THE ORDER INSIDE IS THE ORDER THEY ARGUE IN: what the switch governs, what turning
     it off does not do, and where the OTHER switch for the same traces is. -->
<details class="settingsabout">
<summary>per workdir, and what turning it off does not do</summary>
<p id="consentper" class="provnote">Consent is PER WORKDIR: this switch governs one project on this machine, and a second project has a second switch - turning this on turns nothing else on.</p>
<p class="provnote">What turning it off does NOT do: it stops the sending and deletes nothing already stored, so nothing in this switch reaches back into what was stored.</p>
<p class="provnote">Whether loom may USE what was stored is a separate decision with a switch of its own: <a id="consentaccount" href="${CONSENT_ACCOUNT_SLOT}">account &rarr; traces</a>. Turning uploading off here does not withdraw that one, and withdrawing that one does not turn this one off.</p>
</details>
</section>`;
/**
 * WHERE THE SHEET'S OPEN STATE GOES, per request, and it is a HOLE rather than a second piece of markup.
 *
 * THE EMPTY STATE MUST BE VISIBLE BEFORE THE SCRIPT RUNS (card t20261022-t20261023-024629-d583, requirement
 * 3): a machine with no model sends a document whose card is already OPEN, from the same `provider.state()`
 * projection the boot line is written from - so a page with JavaScript off, or a phone whose script has not
 * arrived, still reads "No model is configured yet". With one configured it is shut, which is what the
 * script's own `#settings` fragment does on a press.
 *
 * A SLOT RATHER THAN TWO STRINGS because the artifact holds this markup ONCE: `loombot/page_assets.ts`
 * `servedPage` fills it per request (`viewState`), and the relay build fills it shut at build time
 * (`tools/client_build.ts`) - one template, two moments, no chance of the two spellings of the card
 * disagreeing about .shut.
 */
export const VIEW_STATE_SLOT = "{{settings-view-state}}";

/** The class suffix the slot becomes: " shut" behind a closed sheet, and nothing behind an open one. */
export function viewState(open: boolean): string {
  return open ? "" : " shut";
}

/**
 * THE SHEET'S OWN HEADER: the mark, the name, and the one way out (card t20261028-223848-8416).
 *
 * WHY IT EXISTS. The sheet is a `viewscrim` - `position:fixed; inset:0` - so it covers `#top`, and on a phone
 * the page became ANONYMOUS while it was open: no mark, and the only exit a `close` in a row that named
 * nothing. Xiaohu, 2026-10-28: "when I press settings, should the navigation bar and the loom icon not be
 * covered? but if they are not, the apps are still there - should the settings window rebuild a navigation
 * bar with the icon?" THE TWO HALVES OF THAT ANSWER DIFFER, and this element is the first:
 *
 *   IDENTITY STAYS. Which app this is, and how to leave it, is the whole of what a full-screen view owes a
 *   person. So the sheet carries its OWN header - the mark, the name, and the close - rather than borrowing
 *   the page's top row, which is behind the scrim and stays there. ONE WRITER PER ELEMENT, the rule the file
 *   viewer's header follows: this header owns the mark, the title and `#viewclose`, and nothing else in the
 *   document paints any of the three.
 *
 *   THE APP STRIP DOES NOT COME BACK. Apps are the SESSION surface's: a strip floating over a modal could
 *   swap the frame underneath it, and it scrolls on the same axis the sheet does. So no strip here, ever;
 *   `#appmenu` and `#tabs` stay in `#top`, where the scrim correctly covers them.
 *
 * THE MARK IS `navMark()`, THE ONE DRAWING (`shared/brand_icon.ts`) - the same call the top row's list
 * control makes through `menuMark()`, and the welcome heading makes directly - so there is no second copy of
 * the glyph to keep in step. IT IS INLINE MARKUP AND NOT AN `<img>`: an SVG fetched as an IMAGE resolves
 * `currentColor` against nothing and draws the file's own fallback, which is the measured bug `brand_icon.ts`
 * records at its head (the mark drawn #141414 on a dark strip, zero light pixels). Inlined, the stroke
 * resolves against this header's `color`, so ONE drawing is the dark ink and the light ink it has to be -
 * `tests/settings_header_test.ts` holds it to being inline, to `currentColor`, and to both schemes.
 *
 * `aria-hidden`, because a label already says what it is: the title beside it reads "settings", and the SVG
 * would otherwise announce the draft's own name (the same reason `menuMark()` wraps it).
 */
export const VIEW_HEADER = `<header id="viewhead" class="viewhead">
<span class="viewmark" aria-hidden="true">${navMark()}</span>
<span class="viewname">settings</span>
<button id="viewclose" class="btn" type="button">close</button>
</header>`;

/**
 * THE CARD, with the sections a HOME can act on. `machine` is the machine's own document - the one loombot
 * serves - and it carries the daemon's pair and the device list as well as the model. The edge's document
 * asks for the model alone, because revoking a device is the machine's act and this client holds no
 * credential that could authorise one (`LOOM_CAPS_DEVICES`, `shared/account_line.ts`).
 *
 * THE SCREEN IS THE ADDRESS. `#settingsview` is opened by the client when the fragment is `#settings` OR
 * when the path is a settings address (`client/panel.js` `settingsWanted`) - and the model control is an
 * anchor to exactly that fragment, so a press is an in-page move: Back, reload, a bookmark and cmd-click all
 * mean what they say without one line of handler, and the conversation's socket is not dropped to change a
 * model.
 *
 * .shut IS THE CLOSED STATE and not the `hidden` attribute, for the reason .modelscrim states: these rules
 * are `display:flex`, which outranks the user agent's own `[hidden]` one.
 *
 * THE CLOSE CONTROL IS IN THE HEADER, AND THAT IS A MEASUREMENT RATHER THAN A STYLE (2026-10-23): it used to
 * be the last thing in the card, which was right while the card held one section - and on the machine, where it
 * holds the model, the daemon pair and the devices, it was a full screen of scrolling away from a phone with no
 * Escape key. The top of a screen is where a person looks for the way out, so `VIEW_HEADER` is the card's first
 * row and the button is at its end (`web_panel_css.ts`). It is HERE and not only in the script because a phone
 * has no Escape, which is the same argument the rename dialog and the provider form make in their own words.
 *
 * IT IS THE LAST THING BEFORE THE SCRIPT ON BOTH PATHS, so document order paints it over the panel and the
 * scrim - neither page sets a z-index anywhere and `tests/web_test.ts` pins that zero.
 */
export function settingsView(o: { machine?: boolean; notify?: boolean } = {}): string {
  return `<div id="settingsview" class="viewscrim${VIEW_STATE_SLOT}">
<div class="viewcard" role="dialog" aria-modal="true" aria-label="settings">
${VIEW_HEADER}
${MODEL_SECTION}
${CONSENT_SECTION}
${o.notify ? NOTIFY_SECTION + "\n" : ""}${
    o.machine ? DAEMON_SECTION + "\n" + DEVICE_SECTION : ""
  }</div>
</div>`;
}

/**
 * **THE NOTIFICATIONS SWITCH IS THE RELAY CLIENT'S, AND NO OTHER DOCUMENT HAS IT** (owner, 2026-11-10, card
 * t20261110-051705-967a).
 *
 *   "订阅搬到 relay 源" / "推送通知只在relay上" / "要不要也在 :7777 开一份订阅：不要" - and, of the copy, "我希望简单".
 *
 * IT REVERSES A RULING THIS FILE USED TO CARRY, and the reversal has a mechanical reason rather than a change of
 * taste. On 2026-10-31 the owner said "loombot settings 里不再提供通知选项。loombot账户里才有通知选项。", and the
 * sheet said nothing about notifications. That worked while the switch was on the ACCOUNT page: a page there can
 * ask for permission and can hold a subscription. What it could not do is SEE the panel - `Notification`'s
 * permission and a push subscription both belong to ONE origin, the panel is never on the account's origin, and a
 * service worker only sees tabs of its own origin. So a banner arrived over a page a person was reading, and
 * `relay/peer/notify_sw_source.ts` is where that rule now lives - on the panel's own origin, where the tabs are.
 * The switch follows the worker: `Notification.requestPermission()` has to run from a page on the origin the
 * subscription is made on, inside a person's own press.
 *
 * THE MACHINE'S DOCUMENT STILL SAYS NOTHING, which is the half of the old ruling that stands and is why this is
 * an option rather than a section: a machine's page is served by `loombot` at whatever address it happens to
 * have, it is not the relay's origin, and nothing would arrive. `tests/settings_sheet_test.ts` now pins BOTH -
 * absent from `MACHINE_SETTINGS_VIEW` and present, once, in the relay build's document.
 *
 * THREE ELEMENTS, AND NOT ONE MORE: the label IS the switch's one line, the status line says what happened to
 * the last press, and there is nothing else. No heading (a heading over a one-line switch is the same line said
 * twice), no paragraph explaining a mechanism, and no consent for a thing that does not happen - the iPhone
 * instruction is NOT in these bytes: it appears in the status line, after a press, on iOS only
 * (`client/notify_switch.js`), because before the press it is a warning about an errand nobody asked to run.
 *
 * `disabled` IS IN THE SERVED BYTES, for `CONSENT_DEFAULT`'s reason: a control nothing is listening to must not
 * look pressable, and the script is what listens. The status line ships empty and the script fills it with the
 * state it reads from the browser - a page with no script offers nothing and claims nothing.
 */
export const NOTIFY_SECTION = `<section id="settingsnotify" class="fieldcol">
<label id="notifyrow"><input type="checkbox" id="notifybox" disabled> notifications - be told on this browser when a machine needs you</label>
<p id="notifysay" class="provnote" role="status"></p>
</section>`;

/**
 * THE RELAY CLIENT'S DOCUMENT: the model section in a card, shut, filled in by `tools/client_build.ts` - AND the
 * notifications switch. It is a second constant rather than a parameter at the call site because the difference IS
 * the claim: this document is the only one whose origin can receive a push, so it is the only one that may offer
 * the switch, and a caller that had to remember to say so could forget.
 */
export const RELAY_SETTINGS_VIEW = settingsView({ notify: true });

/** THIS MACHINE'S DOCUMENT: the same card, with the daemon pair and the devices under the model. */
export const MACHINE_SETTINGS_VIEW = settingsView({ machine: true });
