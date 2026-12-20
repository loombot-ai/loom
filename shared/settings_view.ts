// THE SETTINGS PAGE: ONE FULL-SCREEN PAGE WITH LABELLED BLOCKS (the owner, 2026-11-24; a page of the app rather
// than a page in the drawer since 2026-11-25, when he used the first version and said it was too cramped).
//
// WHAT THIS REPLACED, AND WHY. Until 2026-11-24 this markup was a SHEET: a `viewscrim` fixed over the whole
// document, with its own header, a `close` button, and a top level of rows that each went somewhere - the model row
// jumped down the card, and a second row walked off to a page of its own at `/pii`. The owner used it and called it a
// mess: changing a model was `Settings`, then a row, then edit, and registering a sensitive value meant leaving the
// app altogether for a screen with a close button of its own.
//
// SO THERE IS ONE PAGE AND NO SECOND LEVEL. Pressing `Settings` in the drawer opens this page - the screen, with the
// drawer closed behind it - and the app bar's `close` returns to the session view; every block is a SMALL label over
// a rule,
// in the same 12px uppercase as the `sessions` heading, with its whole content visible by scrolling. Nothing expands
// into a second screen, nothing hides behind `advanced`, and no block repeats its own name in a heading.
//
// ONE GAP, 12px, BETWEEN EVERYTHING (the owner, 2026-11-25): the label to its rule, the rule to the first row, and
// the space before the next block's label are the same number, so four blocks read as one page instead of four
// cards at four rhythms. `shared/web_panel_css.ts` owns the number (`--sp-3`, 12px) and the rows' arithmetic;
// nothing here sets a space of its own.
//
// THE MODEL'S BLOCK says one fact per row - which model - and carries edit and delete on the row itself; the
// sensitive block says one fact per row - the name, its marker and its shapes - and never a value.
//
// NOTHING HERE IS A RULE ABOUT A VALUE OR A MODEL. Whether a sensitive value is acceptable (a value at all,
// the groups, the length table, the name's alphabet), WHETHER IT IS MASKED AT ALL (a short one is stored and
// not masked), and how many characters of each of its shapes are `#`, are `loom/pii.ts`'s;
// what a model entry is, is `loom/providers`'. This module is markup and one sentence per block.
//
// THE COMMENTS BELOW ARE SERVED TO NOBODY: `withoutComments` strips HTML comments from markup as it is built
// (`tools/page_build.ts`), on both paths.

/**
 * THE SENSITIVE VALUES: WHAT LEAVES THIS MACHINE AS A MARKER INSTEAD OF ITSELF.
 *
 * ONE BLOCK, ONE SENTENCE, ONE ROW PER VALUE, AND A LABELLED FORM UNDER THEM (the owner, 2026-11-25). The sentence
 * says what the list is for, in a person's words and never in the product's (`[[masked sin]]` is the marker itself,
 * so the sentence shows the thing it describes). **IT MUST BE TRUE FOR A SHORT VALUE TOO**: a value under the floor is stored and NOT masked, and its own row says `not masked - too
 * short`, so a sentence promising that everything added here is replaced by `[[masked name]]` would contradict
 * the row two lines under it - hence the second sentence, which is the consequence and not a rule.
 * Each row is the name, the marker that replaces it, and its shapes
 * with every character but a separator as `#` - which is the whole of what a saved value may show, because a value
 * is never drawn again once it is saved. THE FORM IS LABELLED `add a value` because unlabelled it was the second of
 * two things in one run of text, with nothing to say where the reading stopped and the typing began.
 * THREE LINES OF PROSE ABOUT THE ELEMENTS ARE GONE, by the owner's own rule that a label explained underneath it is
 * forbidden here (2026-11-26): `No values registered on this machine yet.` (an empty list says it, and the form below
 * says what it is for), and a save's own `saved sin` - the new row appearing is the answer (client/panel.js, piiDraw
 * and piiWrite). A block with nothing to say says nothing.
 *
 * WHERE THE RULES ARE. Nowhere in this file: `loom/pii.ts` validates a value (a value at all, the groups, the
 * length table, the name's alphabet, the duplicate), decides WHETHER IT IS MASKED (a value under
 * the floor is stored and replaced nowhere), and computes the shapes. The page CALLS it, over
 * `POST /apis/pii` (`loombot/pii_api.ts`), and the client renders what the answer carries - so a person's typing
 * is judged by the same functions `loom pii add` uses, and there is no second copy to drift.
 *
 * **THE FORM'S VALUE BOX IS A PLAIN FIELD, AND THAT IS DELIBERATE** (the owner, 2026-11-29, reversing this file's
 * 2026-11-24 rule): masking defends against someone reading over your shoulder, and it costs a TYPO in the one field
 * where a typo is SILENT and PERMANENT -- a value entered with one wrong digit never masks anything, and nothing tells
 * the person. He is typing his own number on his own machine. So: no mask, no reveal control, no second state. What a
 * SAVED value shows is unchanged: the list draws its shapes (`#` for every character but a separator) and never the
 * value, and `autocomplete` stays off because a browser's saved password has nothing to do with a registered literal.
 */
export const SENSITIVE_SECTION = `<section id="settingssensitive" class="settingsblock">
<p class="blocklab">sensitive info</p>
<p id="piisaid" class="blocksaid">Some values identify you: a social insurance number, a card number, a passport number. Add one here and it is replaced by [[masked name]] wherever it would otherwise be sent to the model - so the model knows a value is there, but never sees it. A value shorter than 8 characters - 6 when it is not a number - once its spaces, dashes, dots and parentheses are gone is not masked: it is kept for code to use, so anything that prints it sends it to the model in the clear. A word-like value of 6 or more characters is masked wherever it appears - inside a longer word too, and in the instructions loom gives the agent and the files it reads. The transcript now holds [[masked name]] where the value was. Nothing else changes: your work with the model carries on, and the original stays where you keep it.</p>
<ul id="piilist" class="piilist blocklist"></ul>
<p id="piimsg" class="provnote" role="status" hidden></p>
<!-- **AN ACTION IS LOWER CASE AND IT REVEALS ITS OWN FORM** (the owner, 2026-11-26, twice in one evening). CASE IS A
     MEANING on this page: UPPERCASE is WHERE YOU ARE (the block labels over their rules) and lower case is WHAT YOU
     CAN DO. "ADD A VALUE" wore the block label's own treatment, so a thing to press read as a fourth heading - and
     it was drawn BEFORE the form it opens, always on screen, whether or not anybody wanted to type a value.
     It is an ACTION now: lower case, in the right-hand action column, and the form is SHUT until it is pressed -
     exactly what add a model already does, because these two are the same kind of thing.
     THE FORM IS SHUT BY THE ATTRIBUTE and not left out of the document, which is this page's rule everywhere: the
     served-bytes census (tests/loombot_page_assets_test.ts, tests/settings_page_test.ts) counts the ids a request
     fills, so a form that existed only under a script would be a form no census could find. A shut form is not on
     the screen, which is what the owner is asking for. -->
<div class="actionrow">
<button id="piiaddgo" class="blockaction blockact" type="button" aria-expanded="false" aria-controls="piiadd">add a value</button>
</div>

</section>`;

export const MODEL_SECTION = `<section id="settingsmodel" class="settingsblock">
<p class="blocklab">model</p>
<!-- **ONE SENTENCE, BECAUSE NOTHING SAID THAT PRESSING A MODEL DOES ANYTHING** (the owner, 2026-11-27). The
     name is the 'use this' press - pressing it makes new sessions run on that entry - and the page had never
     said so: the mark moved, which is the answer to a press somebody has already made. MUTED, AND ITS SIZE IS THE
     LABEL'S (corrected twice: the meta line's 12, then the body's 16, and since
     2026-11-28 the label's 14, one step under the rows' own content) - it is a sentence a person reads under a
     block label, and the page has ONE size for that role, the same size as the label over it
     (test/browser-test/role_gate.ts, role 4).
     THE WORDS ARE THE WHOLE OF IT: no explanation of what a model is, and no mention of the mark - a sentence
     that explained the tick would be a page explaining its own answer. -->
<p id="modelhint" class="blockhint">Press a model to make it the one new sessions run on.</p>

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
<ul id="provlist" class="modellist blocklist"></ul>
<div class="actionrow">
<button id="provadd" class="blockaction blockact" type="button">add a model</button>
</div>
<!-- **THE LIST'S OWN LINE, AND IT IS OUTSIDE THE FORM ON PURPOSE.** What it says is about the ENTRIES - saved,
     renamed, removed, and which one new sessions run on - so it has to outlive the editor CLOSING, which is
     exactly where a successful save ends up. It used to sit inside the form, on the reasoning that a refusal
     and a 'use this' answer are one kind of fact; the cost was that a save wrote its own confirmation into
     the line that save had just hidden, so a save that worked said nothing at all. -->
<!-- SHUT IN THE SERVED BYTES, like every other line the script fills: an EMPTY paragraph is still a flex item,
     so it cost the block a gap on each side and the next block's label sat 12px further down than the rule above
     the list did (the owner, 2026-11-25). provNote shows it when there is something to say. -->
<p id="provmsg" class="provnote" role="status" hidden></p>
<!-- **THE FORM, IN THE ORDER THE COUPLING GIVES IT.** The first four fields are what an entry IS - the
     name it is saved under, the protocol it speaks, the model id, and the endpoint that names the service
     - and the fifth is what that service's key is called, which is why it follows the endpoint. Then the
     two numbers. LABELS ARE THE CONFIG KEYS themselves, lowercase, because the only vocabulary anybody has
     to learn is the file's. -->
<!-- **THE FORM IS CLOSED UNTIL SOMEBODY ASKS FOR IT**: the list of configured models
     and 'add model' are what a person arrives at, and the editor is opened by ONE OF THE ROW'S VERBS or by
     'add model' - the 'edit' pattern the file viewer already uses, view first and Save back to view. THE
     HIDDEN ATTRIBUTE is set here AND a CSS line makes it count (PANEL_CSS: .fieldcol is display:flex, and an
     author rule outranks the user agent's own [hidden] one), so the form is closed in the served bytes as well
     as under the script. THE ONE CASE THAT OPENS IT ON ARRIVAL IS A MACHINE WITH NOTHING CONFIGURED, where a
     closed form would make the page a dead end (the script's own reason, provApplyView). -->

</section>`;

/**
 * THE MACHINE'S OWN CONTROL, IN A PLACE OF ITS OWN: stopping loombot is a fact about the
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
 * **WHAT A REVOCATION TAKES AWAY IS SAID AT THE PRESS, NOT UNDER THE LIST** (the owner, 2026-11-26). The sentence
 * that used to stand under the list - about a browser being signed out and a new code bringing it back - was a
 * label explained underneath it, which is the shape he struck from every other row of this page; it is deleted.
 * What a person must not get wrong is that revoking signs a BROWSER out and does not switch a machine off, so each
 * confirmation (`devWarningOne`, `devWarningAll`) carries both halves at the moment of the press - the one place the
 * fact is needed, and the one place it cannot go stale behind a fold.
 * THE LIST DRAWS ITSELF ONCE, from GET /apis/devices: unlike the panel's session list this is not re-read
 * on a clock, and unlike the model's state it is not embedded - it changes when somebody acts on this
 * sheet, and the answer to every write here carries the new list so the client cannot draw a list the
 * server does not agree with.
 */
export const DEVICE_SECTION = `<section id="settingsdevices" class="settingsblock">
<p class="blocklab">devices</p>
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
<ul id="devlist" class="devlist blocklist"></ul>
<!-- **REVOKE ALL IS THE LIST'S OWN LAST ROW** (the owner, 2026-11-26): it CLEARS rows, so it wears a row - the same
     hairline, the same 44px, the same LEFT edge as the entries above it - with muted words, because it is a verb
     about the list rather than an entry in it. It was a boxed button floating at the right of a strip, which is the
     third drawing of the same idea on one page (the others: a row action, and a form's submit).
     DISABLED IN THE BYTES and enabled by the answer that counts the live devices: a control whose answer is not in
     yet must not look pressable, and with no script at all this page cannot revoke anything anyway. -->
<div class="actionrow">
<button id="devrevokeall" class="blockaction blockact devrevokeall" type="button" disabled>revoke all</button>
</div>
</div>
<!-- **THE SENTENCE UNDER THE LIST IS DELETED, AND THAT IS THE RULE RATHER THAN A TIDY-UP** (the owner,
     2026-11-26: a label explained underneath it is forbidden on this page). "Revoking signs that browser out. It
     can pair again with a new code." stood here and explained the rows above it - exactly the shape he struck from
     every other row. WHAT A PERSON STILL MUST NOT GET WRONG IS SAID AT THE PRESS: the confirmation names the row
     and carries both halves (signed out here, and a new code brings it back) - devWarningOne / devWarningAll in
     client/panel.js - which is the moment the fact is needed. -->
<p id="devmsg" class="provnote" role="status" hidden></p>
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
    ? `<p id="consentdir" class="blocksaid">This workdir: ${esc(v.workdir)}</p>`
    : `<p id="consentdir" class="blocksaid" hidden></p>`;
  const say = v.state === "on"
    ? "Uploading is ON for this workdir: each compacted segment is carried to your account."
    : v.state === "unreadable"
    ? "Uploading is OFF for this workdir, because the record that would say otherwise cannot be read - " +
      "and a record this file cannot read exactly sends nothing."
    : v.state === "unread"
    ? "Whether uploading is on is a fact about the machine, not about this page: the sheet reads it over " +
      "the link when it opens."
    : at === null
    ? "Uploading is OFF for this workdir, and it has never been on - there is no consent record here, and " +
      "a workdir with no record sends nothing."
    : "Uploading is OFF for this workdir.";
  const turnedOn = v.state === "on"
    ? `Turned on at ${when} - the time the consent was given.`
    : at === null
    ? ""
    : `Turned on at ${when} - kept after a revoke on purpose: the record answers "was this ever on, and ` +
      `since when", which deleting it would destroy.`;
  const warn = v.state === "unreadable" ? (v.error ?? "the record could not be read") : "";
  return `<div id="consentstate" class="fieldcol" data-consent="${v.state}">
<label id="consentrow" class="consentrow"><input type="checkbox" id="consentbox"${
    v.state === "on" ? " checked" : ""
  } disabled><span class="blocksaid">Upload traces from this workdir.</span></label>
${dir}
<p id="consentsay" class="blocksaid">${say}</p>
<p id="consentat" class="blocksaid"${turnedOn ? "" : " hidden"}>${turnedOn}</p>
<p id="consentwarn" class="provnote bad"${warn ? "" : " hidden"}>${esc(warn)}</p>
</div>`;
}

/** `& < > " '` - the five characters that turn a path, or a time read out of a file, into markup. */
function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

/**
 * THE SECTION ITSELF: a heading, then this workdir's state - the switch, the directory it governs, whether
 * uploading is on and since when - and then the two facts a person must not get wrong, each ONE line.
 *
 * **THE FOLD IS GONE, AND IT WAS THE PAGE'S FOURTH INTERACTION SHAPE** (2026-11-28). The three explanatory
 * paragraphs stood behind a `<details>` because the owner's verdict on them was "也是字太多，不清晰。" - too
 * many words, unclear - so they were demoted rather than deleted (apps/loom-account's rule, 75286e2). But a
 * demotion is still a SHAPE, and this page has one: a block label, the lines of prose under it, and rows.
 * A ▶ that opens three paragraphs is neither, and it hid the one sentence on the page that says what turning
 * this off does NOT do - a fact a person needs BEFORE the press, not after finding a summary.
 * SO THE FIX IS FEWER WORDS RATHER THAN ANOTHER SHAPE: the three paragraphs became two prose lines, and what
 * `tests/consent_door_test.ts` holds is still in the served bytes ("Consent is per workdir", "deletes
 * nothing already stored", the account link).
 *
 * `class="fieldcol"` is the shared column primitive (SHELL_CSS), so the block's own lines are spaced by the
 * page's scale rather than by a margin invented here - and it is a class the sheet already uses for the
 * model's form and the device list.
 */
export const CONSENT_SECTION = `<section id="settingsconsent" class="settingsblock">
<p class="blocklab">traces</p>
${CONSENT_DEFAULT}
<p id="consentper" class="blocksaid">Consent is per workdir. Turning it off stops the sending and deletes nothing already stored.</p>
<p class="blocksaid">Whether loom may USE what was stored is a separate decision with a switch of its own: <a id="consentaccount" href="${CONSENT_ACCOUNT_SLOT}">account &rarr; traces</a>.</p>
</section>`;

/** WHERE THE PAGE GOES IN THE DOCUMENT, per home: `shared/web_page_html.ts` puts the slot at the TOP LEVEL of the
 * body, after `#panel` and last before the script - so the page is a view of the app and paints over the drawer,
 * the app panel and the top row with no z-index. `tools/page_build.ts` writes the machine's page in and
 * `tools/client_build.ts` the edge's: one template, two documents, no chance of the two disagreeing. */
export const SETTINGS_PAGE_SLOT = "{{settings-page}}";

/**
 * THE PAGE ITSELF: a header, the model block, the sensitive values, and - on the machine only - the devices, the
 * traces switch and the daemon's own pair.
 *
 * **THE PAGE IS A VIEW OF THE APP, NOT A PAGE IN THE DRAWER** (the owner, 2026-11-25). It is a TOP-LEVEL element
 * (`shared/web_page_html.ts` inserts it outside `#panel`, last in the body) and it takes the viewport's own width:
 * the first version put all of this in the sidebar's 390-px column and the owner's verdict was "这太挤了" - too
 * cramped. `.settingsinner` is the one column inside it, capped at the app's own lane (`--lane`) so a desktop gets
 * a page and not a stretch of rows, and a phone gets the whole screen.
 *
 * **THE WAY OUT IS THE APP BAR'S ACTION SLOT, AND THIS PAGE HAS NO BAR OF ITS OWN** (the owner, 2026-11-25). The
 * first full-screen version drew a header that only LOOKED like the app's top row - its own `‹ sessions` at the
 * left, its own word in the corner - and he struck that out: one bar, shared, and what differs between the two
 * views is the SLOT'S CONTENT, never a second implementation of the bar. So the bar above this page is
 * `shared/web_page_html.ts`'s own `#top`, its right-hand slot holds `close` while this page is up
 * (`body[data-view="settings"]`, `shared/sheet_text.ts`), and pressing it returns to the session view.
 *
 * AND THE PAGE SAYS WHAT IT IS IN ITS OWN CONTENT: the `settings` title under the bar, then the blocks - a bar whose
 * action says `close` must not also have to say where you are. The settings place's address (a `#settings`
 * fragment, or `/settings` itself) is left by the script (`client/panel.js` settingsBack) - a reload on
 * `/settings` opens this page again, and the same control leaves it again.
 *
 * `hidden` IS THE CLOSED STATE, and `shared/web_panel_css.ts` names `#settingspage[hidden]` beside it: an author
 * display rule would otherwise outrank the user agent's own `[hidden] { display:none }`, which is the trap this
 * file's stylesheet has hit three times.
 *
 * THE DAEMON PAIR IS THE MACHINE'S AND IS INVISIBLY EMPTY IN A RELEASE (stripDevOnly), so it carries no rule of
 * its own - see DAEMON_SECTION.
 */
/**
 * **THE PAGE'S OWN FIELDS, AND THE ONE DIALOG THAT BORROWS THEM** (the owner, 2026-11-28).
 *
 * WHAT THIS IS NOT: a dialog. There is no cover, no scrim, no card, no title and no action row here, because the
 * card is built in exactly ONE place -- `client/panel.js` `dialogBuild` -- and every dialog in this tree is that
 * one function: a session's rename, a session's model, a model, a value, and every destructive confirm.
 *
 * WHAT IT IS: this page's markup -- the two field groups and the one sentence a destructive confirm carries -- in
 * ONE container, shipped hidden, which the card takes into its body when a mode needs it and gives back when it
 * closes. One element rather than a copy per mode, and the page keeps its own markup: a page whose script never
 * runs has fields that are never drawn and never reached, which is what `hidden` says.
 *
 * WHICH OF THEM A MODE SHOWS is the page's half of "one card, several modes" (`client/panel.js` `dialogFields`):
 *
 *   model     #provform       and the card's action is save
 *   value     #piiadd         and the card's action is save
 *   confirm   #dialogloss     one sentence, and the card's action is delete (or revoke) - boxed, and RED
 *
 * THE TITLE IS THE CARD'S and the script writes it on every open, because the subject is a name that only the
 * answer has: add a model, edit GLM-5.3-Flash, delete sin, revoke the phone in my pocket.
 *
 * **AND A FORM'S REFUSAL IS ABOVE ITS FIELDS** (#provcheck for a model, #piiformsaid for a value), because a
 * sentence under the box a person is typing in is a sentence they scroll past. Each is INSIDE its own field
 * group, so a refusal cannot outlive the form it is about.
 *
 * `hidden` IS THE CLOSED STATE, in the served bytes and under the script both: the container takes no room on the
 * page, and the card's own `[hidden]` line (`.dialogcover[hidden]`, shared/web_panel_css.ts) is what keeps the
 * card down -- an author display rule would outrank the user agent's own.
 */
export const DIALOG_FIELDS = `<div id="dialogfields" hidden>
<p id="dialogloss" class="dialogloss provnote" hidden></p>
<div id="provform" class="fieldcol" hidden>
<!-- verify is not a submit, so it is not in the submit row: it is the form's own LAST LINE, under the fields and
     directly above the card's action row (the owner, 2026-11-28). IT WAS ABOVE THE FIELDS FIRST and he reported it as
     MISSING on the deployed page, which is what an action above the first field is: the first thing under the card's
     title reads as the form's header, it says nothing about what it will check until something has been typed, and it
     is nowhere near the decision it informs. THE RULE, for this form and any future one: a NON-COMMIT action on a
     form lives at the END of the fields - never above them, and never as a third control in the commit row
     (cancel / save stays two). -->
<!-- **THE FORM'S OWN LINE, AND IT DIES WITH THE FORM.** Two things are said here and nothing else: the
     answer to pressing verify, and a refusal that stops a save before it is sent. It is INSIDE #provform
     because a fact about ONE entry's editor must not outlive it - the answer to a check of A used to be
     read in B's editor, which is this element's whole reason for existing.
     WHERE THE PER-ROW STATE LIVES: the check's answer is drawn here and nowhere else, and the editor it
     belongs to is one number, provCheckTick in client/panel.js - every open, every close and every press
     bumps it, and an answer whose number has moved on is DROPPED rather than drawn (panel.js, provVerify).
     There is no second copy of a result: not in a variable, not on the row, not in the answer's state. -->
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
<!-- **THE SERVICE, AND WHERE THE VENDOR GOES**: an endpoint is the field a service
     belongs in, and it is the one that DECIDES the field below it - which is why it comes first. **THE
     SUGGESTIONS ARE DATA**: the script fills the menu below from the server's own table (a label, an
     endpoint and the name of the key variable), keyed by the protocol chosen above; choosing a row fills
     THIS box and the keyEntry box, so the endpoint and the variable that goes with it are one answer rather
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
     showed it sitting over the keyEntry field BESIDE the box it belongs to. So the list is markup here - drawn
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
<label class="provlab" for="provenv">key</label>
<!-- **THE KEY IS A PII ENTRY NOW**: the value lives in ~/.loom/pii.json (0600) and
     the CONFIG holds only the name it is stored under. So the row is a PICKER over the names this machine
     already has - each option carrying the SHAPE of its value and never the value itself - with one last
     option that is the way to add a new one: a name box (prefilled with the protocol's own default name) and
     a value box. An existing name offers the value box too, where empty means KEEP and a new value replaces
     the stored one; a save writes addPii / editPii FIRST and the entry keyEntry after it, so a refused key
     leaves the config unwritten. -->
<select id="provenv" class="provfield" autocomplete="off"></select>
<input id="provkeyname" class="provfield" type="text" autocomplete="off" spellcheck="false" placeholder="the name ~/.loom/pii.json stores this key under" hidden>
<!-- **THE KEY'S BOX IS MASKED** (type="password"), unlike the sensitive block's own value box: this field
     is a long random key PASTED once, not a number typed from memory, so there is no typo to read back -
     and a key on a shoulder is the whole thing worth hiding. It is the document's ONE password field. -->
<input id="provkeyvalue" class="provfield" type="password" autocomplete="off" spellcheck="false" placeholder="the key itself: stored in ~/.loom/pii.json (0600), never in the config file">
<!-- ONE LINE UNDER IT: whether the picked name has a value in the pii list, and what shape that value
     leaves as; or that it has none yet. The script fills it from the state the route already answers with. -->
<p id="provkeystate" class="provnote"></p>
</div>
<!-- **THE SIGN-IN BLOCK: WHERE baseUrl AND keyEntry WERE, FOR THE ONE PROTOCOL THAT HAS NEITHER**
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
<button id="provcodexgo" class="btn" type="button" hidden>sign in with Codex</button>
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
<div class="verifyme"><button id="provverify" class="blockaction blockact" type="button">verify</button></div>
<!-- **THE ANSWER SITS UNDER THE PRESS THAT ASKED** (owner, 2026-11-28): verify is the last thing in the fields,
     and its sentence used to be drawn at the TOP of the card (provcheck, above the first field), so pressing a button
     at the bottom made a line appear far above it and the result read as unrelated to the press. The line is here now,
     and it is the SAME element with the same id, so the script is unchanged. -->
<p id="provcheck" class="provnote" role="status" hidden></p>
</div>
<form id="piiadd" class="fieldcol" hidden>
<p id="piiformsaid" class="provnote bad" role="status" hidden></p>
<div class="fieldrow">
<label class="provlab" for="piiname">name</label>
<input id="piiname" class="provfield" type="text" autocomplete="off" spellcheck="false" placeholder="what to call this value">
</div>
<div class="fieldrow">
<label class="provlab" for="piivalue">value</label>
<!-- THE VALUE BOX IS A PLAIN FIELD, DELIBERATELY: A MASK COSTS A TYPO IN THE ONE FIELD WHERE A TYPO IS SILENT AND
     PERMANENT - a value entered with one wrong digit never masks anything, and nothing tells the person. He types his
     own number on his own machine, so what is typed is shown, and there is no reveal control and no second state. -->
<input id="piivalue" class="provfield" type="text" autocomplete="off" spellcheck="false" placeholder="the value itself">
</div>
<div class="fieldrow">
<label class="consentrow"><input type="checkbox" id="piiagent"><span class="blocksaid">the agent may use this value in a repl</span></label>
</div>
</form>
</div>`;

export function settingsPage(o: { machine?: boolean } = {}): string {
  return `<div id="settingspage" class="settingspage" hidden>
<div id="settingsinner" class="settingsinner">
<h1 id="settingstitle" class="settingstitle">settings</h1>
${MODEL_SECTION}
${SENSITIVE_SECTION}
${o.machine === true ? DEVICE_SECTION + "\n" + CONSENT_SECTION + "\n" + DAEMON_SECTION : ""}
</div>
${DIALOG_FIELDS}
</div>`;
}

/**
 * THE TWO HOMES' PAGES, built here rather than in the two builds, so the markup above is written once.
 *
 * THERE IS NO NOTIFICATIONS BLOCK, IN EITHER (the owner, 2026-10-31: "loombot settings 里不再提供通知选项。loombot
 * 账户里才有通知选项。"). Not a toggle, not a disabled toggle, and not a paragraph saying where the feature went: the
 * panel's account row is the answer to "where do I turn notifications on", and `tests/settings_page_test.ts` pins
 * the absence in both documents so a block cannot come back by being quietly rendered.
 */
export const SETTINGS_PAGE = settingsPage();

/** THIS MACHINE'S DOCUMENT: the same page, with the devices, the traces switch and the daemon's pair under it. */
export const MACHINE_SETTINGS_PAGE = settingsPage({ machine: true });
