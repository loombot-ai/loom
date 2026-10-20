// THE SETTINGS PAGE, at `/settings`: the model in the RIGHT-HAND COLUMN, with its own URL.
//
// A DOCUMENT AND NOT A SHEET, which is the whole point: a sheet cannot be pasted into a message, cannot be
// reloaded, cannot be reached by Back and cannot be bookmarked. So the configuration is a page, served at
// THREE addresses that are the same page - `/settings`, `/settings/models` and `/settings/devices` - and
// each section's name is one of them so a link can point at it (loom-hq/docs/remote-access.md 7.4d names the last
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
import { panelHtml, SHELL_CSS } from "./web.ts";
import { menuMark } from "../shared/brand_icon.ts";
import { documentShell } from "../shared/document_shell.ts";
import { MODEL_SECTION } from "../shared/settings_view.ts";

/** One head, one body - the same head `home_page.ts` writes, so a viewport tag cannot exist on one page
 *  and not another. */
const shell = (title: string, body: string) => documentShell({ title, css: SHELL_CSS, body });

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
 * have been let in (loom-hq/docs/remote-access.md 7.6: `label / created / last seen / address`, one `revoke` per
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
 * ONE SCRIPT, and it is PANEL_JS: the sidebar's list reads itself here exactly as it does everywhere else, and the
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
${MODEL_SECTION}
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
<!-- **THE DEVICES: WHAT HAS PAIRED WITH THIS MACHINE, AND HOW TO TAKE ONE BACK** (loom-hq/docs/remote-access.md
     7.6, built 2026-10-06, asked for by Xiaohu as "build the device panel first"). Until this section existed
     there was NO WAY to revoke a lost phone anywhere in the product: the pairing half had been live for a
     day, the design had been on paper since section 7.6, and a phone you could pair was a phone you could
     never take back except by hand-editing a JSON file.
     **THE FIRST PARAGRAPH IS NOT A HINT AND IS NOT SCRIPTED**: it is in the served bytes, un-hidden, because
     the one thing a person must not get wrong here is what pressing revoke did and did not do - it revokes a
     KEY (a row in this machine's table), not access to a MACHINE, and there is no relay yet for it to
     reach (the second paragraph's whole job).
     THE LIST DRAWS ITSELF ONCE, from GET /devices: unlike the panel's session list this is not re-read at all, and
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
<!-- THE SCRIPT ELEMENT IS A SEAM NOW AND NOT A PLACE FOR CODE (2026-10-15). This page's script is a
     module under client/ (client/pages/settings.js); the build bundles it into /assets/<name>.<hash>.js,
     and loomd/page_assets.ts replaces this element with a script src that keeps these attributes.
     tools/page_build.ts REFUSES a document that has a script of its own, so this can only ever be the
     empty one: the panel, the composer and this page's own lines are that module's business.
     AND THE TAIL IS NOT HERE EITHER: documentShell closes the body and the document, and a second
     </body></html> on this line is what shipped 14 doubled bytes into loomd/page_assets.json and,
     through this same PAGE, the relay client's committed document, until 2026-10-19. documentShell
     now REFUSES a body that writes one. (NO BACKTICKS ABOVE: this comment is inside the page's own
     template literal, where one ends the string and makes the rest unparseable.) -->
<script></script>`,
  );
}
