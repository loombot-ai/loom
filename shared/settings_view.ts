// THE SETTINGS VIEW'S MARKUP, IN ONE PLACE, AND THE ONE THING THAT CARRIES IT.
//
// ONE SOURCE, ONE HOME, SINCE 2026-10-23 (card t20261022-t20261023-024629-d583). This file used to argue
// about TWO homes - a PAGE loomd served at /settings and a VIEW the relay client carried in its one
// document - and the difference was one nobody chose: the same machine showed the model two ways depending
// on whether you were sitting at it or reaching it from a phone, and the page cost a document navigation,
// a second bundle and a socket replay to reach a form that the other half of the product already had.
//
// XIAOHU'S CALL: unify DOWN, the sheet wins everywhere. So `/settings` is now the SAME DOCUMENT as `/`
// (loomd/routes.ts answers all four addresses with one page), the model control is an anchor to the
// `#settings` fragment on both homes, and this markup is what opens.
//
// WHAT THE SECTIONS COST, because the markup is in EVERY document whether the sheet is open or not
// (`docs/client-split.md`): the model section, and - on the machine only - the daemon pair and the
// DEVICES, which a phone cannot act on (LOOM_CAPS_DEVICES folds that code out of the relay client's
// bundle, so the edge's document does not carry them). `tests/settings_sheet_test.ts` measures both.
//
// THE COMMENTS BELOW ARE SERVED TO NOBODY: `withoutComments` strips HTML comments from markup as it is
// built (`tools/page_build.ts`), on both paths - loomd's skeleton, and the relay view this build inserts.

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
<label class="provlab" for="provprotocols">protocol</label>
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
<div class="fieldrow">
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
     and where from, or that none is set yet and which variable to start loomd with; the script fills it from
     the state the route already answers with. -->
<p id="provkeystate" class="provnote"></p>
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
 * THE MACHINE'S OWN CONTROL, IN A PLACE OF ITS OWN (Xiaohu, 2026-10-05): stopping loomd is a fact about the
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
 * **THE FIRST PARAGRAPH IS NOT A HINT AND IS NOT SCRIPTED**: it is in the served bytes, un-hidden, because
 * the one thing a person must not get wrong here is what pressing revoke did and did not do - it revokes a
 * KEY (a row in this machine's table), not access to a MACHINE.
 * THE LIST DRAWS ITSELF ONCE, from GET /apis/devices: unlike the panel's session list this is not re-read
 * on a clock, and unlike the model's state it is not embedded - it changes when somebody acts on this
 * sheet, and the answer to every write here carries the new list so the client cannot draw a list the
 * server does not agree with.
 */
export const DEVICE_SECTION = `<section id="settingsdevices">
<h2>devices</h2>
<p id="devwhat" class="provnote">What revoking does: it removes that device's key from this machine's own table, and the door closes at once - no restart, and any session that device is holding ends with it (this one included, if you revoke the device you are reading this on).</p>
<p class="provnote">What it does NOT do: it takes nothing back. It does not change what that phone can already reach over the network - the relay half of remote access is not built yet, so nothing here switches a machine off. Revoking takes away a KEY, not a machine: the phone can pair again with a fresh code printed by the terminal loomd is running in.</p>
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
<p id="devmsg" class="provnote" role="status"></p>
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
 * A SLOT RATHER THAN TWO STRINGS because the artifact holds this markup ONCE: `loomd/page_assets.ts`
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
 * THE CARD, with the sections a HOME can act on. `machine` is the machine's own document - the one loomd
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
 * THE CLOSE CONTROL IS IN THE TITLE ROW, AND THAT IS A MEASUREMENT RATHER THAN A STYLE (2026-10-23): it used to
 * be the last thing in the card, which was right while the card held one section - and on the machine, where it
 * holds the model, the daemon pair and the devices, it was a full screen of scrolling away from a phone with no
 * Escape key. The title row is where a person looks for the way out of a screen, and `.viewtitle` is a flex row
 * with the button at its end (`web_panel_css.ts`). It is HERE and not only in the script because a phone has no
 * Escape, which is the same argument the rename dialog and the provider form make in their own words.
 *
 * IT IS THE LAST THING BEFORE THE SCRIPT ON BOTH PATHS, so document order paints it over the panel and the
 * scrim - neither page sets a z-index anywhere and `tests/web_test.ts` pins that zero.
 */
export function settingsView(o: { machine?: boolean } = {}): string {
  return `<div id="settingsview" class="viewscrim${VIEW_STATE_SLOT}">
<div class="viewcard" role="dialog" aria-modal="true" aria-label="settings">
<div class="viewtitle">settings<button id="viewclose" class="btn" type="button">close</button></div>
${MODEL_SECTION}
${o.machine ? DAEMON_SECTION + "\n" + DEVICE_SECTION : ""}</div>
</div>`;
}

/** THE RELAY CLIENT'S DOCUMENT: the model section in a card, shut, filled in by `tools/client_build.ts`. */
export const SETTINGS_VIEW = settingsView();

/** THIS MACHINE'S DOCUMENT: the same card, with the daemon pair and the devices under the model. */
export const MACHINE_SETTINGS_VIEW = settingsView({ machine: true });
