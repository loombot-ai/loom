// THE SETTINGS VIEW'S MARKUP, IN ONE PLACE, AND THE TWO THINGS THAT CARRY IT.
//
// ONE SOURCE, TWO HOMES, and this file is what keeps them from being two copies:
//
//   - `MODEL_SECTION` is the model section ITSELF - the list, the form, the verbs - and it is what the
//     LOCAL CLIENT's `/settings` document carries, inlined into `loomd/settings_page.ts`. It was lifted out
//     of that file and not rewritten, so the served bytes of that page are byte for byte what they were
//     (`tests/loomd_page_assets_test.ts` compares the artifact, and it stays green only while that holds).
//   - `SETTINGS_VIEW` is that same section inside the view the RELAY CLIENT carries in its ONE document,
//     shut until the model control opens it.
//
// WHY THE RELAY NEEDS A VIEW OF ITS OWN AT ALL (card t20261019-055724-c662, Xiaohu 2026-10-19: 那个 model
// 控件打开客户端自己的设置视图,由这些端点喂 = the model control opens THE CLIENT'S OWN SETTINGS VIEW, fed by
// the endpoints the client already has). The relay's sidebar drew `#provbtn` as an anchor to `/settings`,
// but this edge routes by device id and serves one asset: `/settings` is a 404 there whose whole body is
// "this relay routes by device id and this URL names none", and the client document - session list,
// transcript, composer - is GONE with it. The local client was never broken: loomd SERVE a settings page
// and the control is a real link to it.
//
// SO WHAT THE SETTINGS VIEW IS DIFFERS BY HOME, and that is the decision rather than a compromise:
//
//   the LOCAL CLIENT   a PAGE loomd serves (`/settings`, `/settings/models`, `/settings/devices`), which is
//                      what the link goes to. Untouched, and still the only place the DEVICES are managed.
//   the RELAY CLIENT   THIS VIEW, drawn inside the one document the edge serves, opened by the same control
//                      (a `#settings` fragment on this page rather than a walk to another document), and fed
//                      by the endpoints the client ALREADY talks to: GET /apis/provider, POST
//                      /apis/provider, /apis/provider/default, /apis/provider/delete, /apis/provider/verify
//                      - every one of them already made from `client/panel.js` in this build, down the
//                      tunnel. Nothing new is asked of the machine.
//
// THE SECTIONS IT DOES NOT CARRY, AND THAT IS DELIBERATE. Devices are the one part of a settings page that
// belongs to the machine (`LOOM_CAPS_DEVICES` folds that code out of the relay client's bytes entirely), and
// the daemon's own control is dev-only. What both homes can act on is the PROVIDER configuration - "the
// same on both sides" in Xiaohu's words - so the view carries the model section and nothing else. The local
// page keeps its device panel and its `/settings/devices` address.
//
// NOT A SECOND DOCUMENT, AND THAT IS A HARD CONSTRAINT rather than a preference: the edge's asset layer
// holds one document plus the libraries that document names, and `loom-hq/apps/loom-relay/tests/relay_assets_test.ts`
// refuses a second `.html` there. A view inside the one document is the only shape the host allows.
//
// THE COMMENTS BELOW ARE SERVED TO NOBODY: `withoutComments` strips HTML comments from markup as it is
// built (`tools/page_build.ts`), on both paths - the local skeleton, and the relay view this build inserts.

/**
 * THE MODEL SECTION: one section, the machine's provider configuration, and every element the provider
 * script binds to. The ids are the contract with `client/panel.js` (`provValue`, `provShow`, `provSet`,
 * `provDrawList`, `provApplyView` and the rest read them by name), which is why this is markup in one place
 * and not a description two renderers walk.
 *
 * IT IS THE LOCAL SETTINGS PAGE'S OWN BYTES: `loomd/settings_page.ts` interpolates this where it used to
 * hold these lines, and the artifact that page is built into is compared byte for byte by
 * `tests/loomd_page_assets_test.ts`.
 */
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
 * THE RELAY CLIENT'S SETTINGS VIEW: the same section, in a card, SHUT until the model control opens it.
 *
 * THE SCREEN IS THE ADDRESS. `#settingsview` is opened by the client when this page's fragment is
 * `#settings` (`client/panel.js`, LOOM_SETTINGS_VIEW), and the model control on this build is an anchor to
 * exactly that fragment - so a press is an in-page move, and Back, reload, a bookmark and cmd-click all
 * mean what they say without one line of handler. There is no `/settings` on this origin to walk to.
 *
 * `.shut` IS THE CLOSED STATE and not the `hidden` attribute, for the reason `.modelscrim` states: these
 * rules are `display:flex`, which outranks the user agent's own `[hidden]` one.
 *
 * THE CLOSE CONTROL IS HERE RATHER THAN ONLY IN THE SCRIPT because a phone has no Escape, which is the same
 * argument the rename dialog and the provider form make in their own words.
 *
 * IT IS APPENDED AFTER THE PANEL AND THE SCRIM BY THE BUILD, so document order paints it over both - this
 * page sets no z-index anywhere and `tests/web_test.ts` pins that zero.
 */
export const SETTINGS_VIEW = `<div id="settingsview" class="viewscrim shut">
<div class="viewcard" role="dialog" aria-modal="true" aria-label="settings">
<div class="viewtitle">settings</div>
${MODEL_SECTION}
<div class="actrow">
<button id="viewclose" class="btn" type="button">close</button>
</div>
</div>
</div>`;
