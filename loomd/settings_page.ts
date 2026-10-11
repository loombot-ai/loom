// THE SETTINGS PAGE, at `/settings`: the model in the RIGHT-HAND COLUMN, with its own URL.
//
// A DOCUMENT AND NOT A SHEET, which is the whole point: a sheet cannot be pasted into a message, cannot be
// reloaded, cannot be reached by Back and cannot be bookmarked. So the configuration is a page, served at
// THREE addresses that are the same page - `/settings`, `/settings/models` and `/settings/devices` - and
// each section's name is one of them so a link can point at it (docs/remote-access.md 7.4d names the last
// one as the device panel's address and is explicit that it needs a session rather than being part of the
// door).
//
// THE CONTENT IS IN `main`, NOT IN `#panel`, and that is load-bearing at phone widths: SHELL_CSS gives
// `main` the room the fixed panel occupies on a desktop (padding-left) and drops the panel to a DRAWER
// under 720px. Content put inside `#panel` would be full width on a desktop and a sliver on a phone;
// content in `main` is in the column at every width, which is what a settings page has to be.
//
// IT IS ITS OWN FILE for the reason every literal in this directory has one - a page source is a template
// literal, and a stray backtick ends the string and makes everything after it unparseable - and because this
// form belongs to a page of its own rather than to markup two other pages also carry.
import { PANEL_JS, panelHtml, SHELL_CSS } from "./web.ts";
import { ICON_LINKS, menuMark } from "./brand_icon.ts";

/** One head, one body - the same head `home_page.ts` writes, so a viewport tag cannot exist on one page
 *  and not another. */
const shell = (title: string, body: string) =>
  `<!doctype html>
<html><head><meta charset="utf-8"><title>${title}</title>
${ICON_LINKS}
<meta name="viewport" content="width=device-width, initial-scale=1, interactive-widget=resizes-content">
<style>
${SHELL_CSS}</style></head><body>
${body}</body></html>`;

/**
 * THE SETTINGS PAGE: the model, the machine's own control under it, and the sidebar beside it like every
 * other page.
 *
 * **THE PHONE'S SECTION IS DELETED (2026-10-05), AND THE NAME WITH IT.** It held one paragraph saying the
 * login code is printed in the terminal - which the pairing page now says for itself, re-printing the live
 * code on request - so it was stale words with no control in it. The name went too (`/settings/phone`, its
 * CSS selector, its mention in three comments), because a deleted section whose name is still a valid
 * address is the same bug this repo spent a day on: the door was gone and the path still landed on it.
 *
 * ONE SECTION PER THING IT CONFIGURES, in the order a new machine needs them - a model first, because
 * nothing runs without one, then the daemon, because it is a fact about the MACHINE rather than about the
 * entry above it, and then THE DEVICES, because that section is about the other machines and phones that
 * have been let in (docs/remote-access.md 7.6: `label / created / last seen / address`, one `revoke` per
 * row, any authenticated device may look and revoke, and a revocation takes effect at once). It is LAST on
 * purpose: it is the section you come to when something has gone WRONG - a phone is lost - and not one of
 * the things a working machine is configured with. Its list arrives by one fetch rather than being embedded
 * the way the model's state is, so the isn't-it-empty sentence starts HIDDEN: a served 'no device has ever
 * paired' would be a claim this page cannot support before the answer is in.
 *
 * THE FIELDS ARE THE CONFIG FILE'S OWN, in the order the COUPLING gives them (Xiaohu, 2026-10-05): name,
 * protocol, model, baseUrl, keyEnv, then the two numbers. The endpoint comes BEFORE the key variable on
 * purpose - the service decides which key variable goes with it - and the order itself is the explanation.
 * Every hint is a PLACEHOLDER rather than a paragraph - a default is stated without being written into the
 * entry as if somebody had chosen it.
 *
 * ONE SCRIPT, and it is PANEL_JS: the sidebar's list polls here exactly as it does everywhere else, and the
 * model's half and the daemon's pair are in that same string, each bound only to the elements it finds. There is no
 * second script tag on this page, which is what `tests/web_test.ts` counts.
 */
export function settingsPage(): string {
  return shell(
    "loom - settings",
    `<!-- THE TOP ROW: the brand and the list control, and NOTHING ELSE. No #where (there is no current
      session on this page), no #tabs and no app controls, because this page has no conversation and no app. -->
<div id="top">
<button id="menu" class="topbtn" type="button" aria-controls="panel" aria-expanded="true"
  title="Hide the session list" aria-label="Hide the session list">${menuMark()}<span id="menubadge" class="dot"
  hidden></span></button>
<span id="brand">loom</span>
</div>
<main id="settings">
<section id="settingsmodels">
<h2>model</h2>
<!-- THE EMPTY STATE, FIRST AND PLAIN: the one thing a person with nothing configured needs to read. The
     script hides it once something resolves. -->
<p id="provempty" class="provnote">No model is configured yet - choose a protocol and a model below, then Save. New sessions use it straight away: there is no restart.</p>
<p id="provwarn" class="provnote bad" hidden></p>
<div id="provnotices"></div>
<!-- **THE CONFIGURED MODELS, AND THIS IS WHAT THE SECTION SHOWS FIRST** once there is something to choose
     between: one row per entry, saying the NAME, the PROTOCOL, the MODEL and the endpoint when it has one,
     MARKING the one that is in use, and carrying the three things a row can do (use it, edit it, remove
     it). A row says nothing else: the answer carries no key at all, so there is none here to leak. -->
<div id="provlistwrap" class="fieldcol">
<p class="provlab">configured models</p>
<div id="provlist" class="provlist"></div>
<button id="provadd" class="provadd btn" type="button" title="Add another model: the form below, saved under its own name">add model</button>
</div>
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
<!-- **THE ONE LINE OF ANSWER THAT BELONGS TO NEITHER HALF**: a refusal from the form and the result of
     pressing 'use this' in the list are the same kind of fact, so this line sits OUTSIDE the form and is
     readable in both. -->
<p id="provmsg" class="provnote" role="status"></p>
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
</section>
<!-- **THE MACHINE'S OWN CONTROL, IN A PLACE OF ITS OWN** (Xiaohu, 2026-10-05): stopping loomd is a fact
     about the DAEMON, not about the model and not about any session, so it is neither in the model form
     nor among the session rows. The line above the button says what pressing it does - filled by the same
     script that fills the button, in a DEV checkout only, so a release ships an invisible empty pair
     (stripDevOnly): a release's lifecycle belongs to whatever supervises it.
     **AND THE PAIR NEEDS A SECTION BECAUSE OF THE MEASURE** (reported by Xiaohu 2026-10-05, and his guess
     was right): directly in <main> it inherited no width at all - the page's own 34rem column is set on the
     sections (#settingsmodels) - so the note, which is white-space:pre-wrap and therefore keeps its long
     line whole, ran past the column to the viewport's edge. In a named section it is in the column at every
     width, and PANEL_CSS names this id beside the model's for exactly that reason.
     IT TAKES THE COLUMN AND NOT THE SEPARATOR: the two elements below are filled by a dev-only script and
     are an empty, invisible pair in a release, and a rule over nothing is a line with no thing under it. -->
<section id="settingsdaemon">
<p id="provdaemonnote" class="provnote" hidden></p>
<div id="provdaemon" class="provdaemon"></div>
<!-- **THE DEVICES: WHAT HAS PAIRED WITH THIS MACHINE, AND HOW TO TAKE ONE BACK** (docs/remote-access.md
     7.6, built 2026-10-06, asked for by Xiaohu as "build the device panel first"). Until this section existed
     there was NO WAY to revoke a lost phone anywhere in the product: the pairing half had been live for a
     day, the design had been on paper since section 7.6, and a phone you could pair was a phone you could
     never take back except by hand-editing a JSON file.
     **THE FIRST PARAGRAPH IS NOT A HINT AND IS NOT SCRIPTED**: it is in the served bytes, un-hidden, because
     the one thing a person must not get wrong here is what pressing revoke did and did not do - it revokes a
     KEY (a row in this machine's table), not access to a MACHINE, and there is no relay yet for it to
     reach (the second paragraph's whole job).
     THE LIST DRAWS ITSELF ONCE, from GET /devices: unlike the panel's session list this is not polled, and
     unlike the model's state it is not embedded - it changes when somebody acts on this page, and the answer
     to every write here carries the new list so the page cannot draw a list the server does not agree with. -->
<section id="settingsdevices">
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
     pressable, and with no script at all this page cannot revoke anything anyway. -->
<div id="devwrap" class="fieldcol">
<p class="provlab">paired with this machine</p>
<div id="devlist" class="devlist"></div>
<div class="actrow">
<button id="devrevokeall" class="btn devrevokeall" type="button" disabled>revoke all</button>
</div>
</div>
<p id="devmsg" class="provnote" role="status"></p>
</section>
</main>
<!-- THE SCRIM AND THE PANEL, in the conversation page order and for the same reason: no z-index exists on
     either page, so document order is what paints the scrim over the content and the panel over the scrim.
     THE MODEL'S DOOR IS DRAWN HERE, GREYED (Xiaohu, 2026-10-11: "同理，设置页面也可以保留按钮，只是变灰就好"). It
     used to be left out, because a link to the page you are already on appears to do nothing -- but
     omitting it cost the sidebar the one row that says WHERE you are, which is the same complaint the home
     page fixed the same way. The new-session link stays the real one: a session starts on the home page. -->
<div id="scrim"></div>
${panelHtml('<a class="open" href="/">new session\u2026</a>', "here")}
<script>
${PANEL_JS}
// THE SAME LIST AS EVERY OTHER PAGE. PANEL_JS defines the renderer, the poll and the chrome, and starts
// none of them: each page calls them with its OWN current session id, and this page has no session, so
// it passes null - the home page calls the same three. WITHOUT THEM THIS SIDEBAR IS THE NEW-SESSION LINK
// AND AN EMPTY #wslist: the markup is the home page's, but the answer the server embedded is never
// painted and never refreshed, which is exactly what 'no session list here' looks like.
panelFirstPaint(null);
refreshPanel(null);
panelTimer = setInterval(function () { refreshPanel(null); }, 3000);
</script></body></html>`,
  );
}
