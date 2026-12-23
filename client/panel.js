// THE SESSION PANEL'S CLIENT CODE: the rows, the action sheet, the model section and the devices,
// the chrome every page needs (the drawer, the scrim, Esc) and the redraw that keeps the rows current.
//
// A REAL MODULE NOW (2026-10-15), where it was one huge `String.raw` literal (`PANEL_JS`) concatenated
// with the device script and interpolated into every page: comments are comments, the names it shares
// with a page are IMPORTS and EXPORTS, and `deno fmt`, `deno lint` and `deno check` read all of it.
//
// WHAT A PAGE GETS BY IMPORTING IT: this file's own load-time wiring (the drawer, the menu button, the
// Esc stack, the first paint) and nothing started -- each page calls `panelFirstPaint` and `refreshPanel`
// with its OWN current id, which is the one thing the pages disagree about, and `setPanelTimer` only if
// it starts a timer at all, which no page here does any more.
//
// THE BOOT VALUES ARE NOT DECLARED HERE: `PANEL_BOOT` and `PROVIDER_BOOT` are written into the document
// AHEAD of this script (`loombot/page_boot.ts`, `page_assets.ts` `servedPage`), and a file that declared
// them would overwrite what the page wrote. `boot.ts` is where they are read.
// deno-lint-ignore-file no-var no-inner-declarations
// (client/README.md: why these two are off here, and why every other rule is on.)
// THE DOOR'S IMPORT MOVED TO `platform.js` (2026-10-17): `renewSession` and `leaveForDoor` are the platform's
// now (which session can be got back from is different in each home), so this file no longer names
// `loomDevice` at all - and an import nobody uses is a name the bundler has to resolve for nothing.
import * as platform from "./platform.js";
import { onSaid, startRemote, whenCarried } from "./platform.js";
import { escLayer, escTop, menuLayer, openMenuLayer, shutMenu } from "./menu.js";
// **AND THEY ARE RE-EXPORTED, BECAUSE THIS FILE WAS THEIR HOME** (2026-12-05): every reader that
// imported a layer from `panel.js` keeps working, and the one place they are stated is `menu.js`.
export { escLayer, escTop, menuLayer, openMenuLayer, shutMenu };
import { panelBoot, providerBoot } from "./boot.js";
// THE ACCOUNT ROW'S ONE WORD THIS PAGE WRITES ITSELF: a press in flight says `Enabling…`, and the row's own
// module is where that sentence lives (`shared/account_line.ts` `ENABLING_LABEL`) - the same copy the server
// draws the two resting states from, so the three cannot disagree. The row's SHAPE stays the server's: nothing
// here builds markup (`acctPress` below reads the row back instead).
// THE SEAM'S OWN COPY: relay/seam.ts is the source and tools/seam_paths.ts renders this. See its head.
import { SEAM } from "../relay/seam.generated.ts";
import { SETTINGS_PATH } from "../shared/settings_path.ts";
import {
  ENABLING_LABEL,
  PRESS_UNBIND,
  UNBIND_LABEL,
  UNBIND_LOSS,
  UNBIND_TITLE,
} from "../shared/account_line.ts";
// THE ONE RULE FOR WHICH PATH NAMES A SESSION: `/session/<id>` here and `/server/<id>/session/<id>` through the
// relay - ONE WORD on both sides since 2026-11-16 (the machine spelled it `/a/` and the relay `/s/` before):
// written once, in the file both client homes share (`client/platform.shared.js`).
import { SESSION_PREFIX, sessionInPath } from "./platform.shared.js";
// THE WORDS A SPAN IS SAID IN ARE `client/words.js`'S NOW (2026-11-29): the ladder this file printed
// every duration with was the one thing another page needed verbatim, so it lives beside the components and this
// file imports it. The DOM-free half of the panel is the part worth sharing; the rest is wired to panel state.
import { began, instantAt, since } from "./words.js";
// THE FOCUS RULE MOVED WITH THE ROW (2026-11-29): `client/focus.js` holds it, because a row drawn from
// `client/block.js` needs the same one. Re-exported here so the four pages that import it from this module keep
// working.
import { keepFocus } from "./focus.js";
export { keepFocus };
import { Block, Button, Title } from "./block.js";
import { sheet as sheetOf } from "./sheet.js";
import { card as cardOf } from "./card.js";
// THE GREETING'S MARK IS THE SHARED DRAWING, IMPORTED (card t20261207-002211-b709 wrote the slot, and card
// t20261207-023345-73a7 made it draw). The document no longer interpolates `navMark()` into the h1 - the h1 is
// the panel's to fill - but the DRAWING is `shared/brand_icon.ts`'s and nothing here may hold a second copy of
// it. `navMark()` rather than `menuMark()` is the form painted for a DOCUMENT: currentColor, so it takes the
// h1's colour and is visible in both themes.
//
// IT IS AN IMPORT NOW, AND THAT IS THE WHOLE OF THIS CARD. b709 could not import it: `LOOMBOT_SVG`'s literal
// carried an XML comment, and `tools/page_build.ts` `clientBundle` refuses a bundle carrying an HTML comment
// opener or a script terminator (either one breaks the `<script>` element a page's code is written into), so
// this module could not be bundled at all. The comment is a `//` note in that file now, and what is left here
// is a drawing - which is why `drawWelcomeWords` may put it in with `innerHTML` (see there). Neither sequence
// is spelled out in this file: the bundle KEEPS comments, so a comment that wrote one would be refused by
// the same check.
import { navMark } from "../shared/brand_icon.ts";
// THE SETTINGS PAGE'S OWN STATE, OUT OF THIS FILE (2026-12-05, card 4cd0): the provider form's draft, the model
// picker, the sensitive values, the devices and the consent switch. One object behind one setter, the same shape
// as the card's `dlg`/`dialogSet` - `settingsSet` merges a patch and paints nothing, because none of it is
// something the screen shows by itself. `client/settings_state.js` says why the element handles stayed here.
import { settingsSet, settingsState } from "./settings_state.js";

/** A line in the panel saying what just happened — an archive path, or why a verb did not work. */
function panelMsg(text, bad) {
  var m = document.getElementById("panelmsg");
  if (!m) return;
  m.textContent = text || "";
  m.className = bad ? "err" : "";
}
/**
 * THE SAME LINE, WITH THE ONE PRESS THAT FIXES WHAT IT SAYS (card t20261024-002409-03ed).
 *
 * A PAGE THAT IS NOT CONNECTED IS OWED MORE THAN A SENTENCE, and the platform decides WHICH sentence and
 * whether there is a press at all (`client/platform.relay.js` `announce`'s `repair`): a renewal the account
 * would not take because its session was not on the request is repaired by signing in, and the sign-in is on
 * the account's page - so this is the door to it, and the person is not sent there by a navigation nobody
 * asked for. `panelMsg` writes TEXT ONLY, which is why a door needs its own writer: setting `textContent`
 * after appending an anchor would delete the anchor.
 *
 * THE HREF IS CHECKED BEFORE IT IS USED, and the check is deliberately structural rather than an origin match:
 * this is the one place on the page that puts a URL the platform handed it into an `href`, and a door is an
 * ABSOLUTE address - `pressDoor`/`repairDoor` build it from THIS DOCUMENT'S OWN ORIGIN (`client/platform.relay.js`
 * `doorAddress`: the relay's front page, which is where a page that cannot reach its machine now sends a person),
 * and `refusalDoor` from the account's own line and one path - so a relative value, a `javascript:` one or a
 * fragment is not a door and is not drawn. The origin itself is not re-checked here because this file cannot see
 * it: that line is the platform's, and a second copy of the rule in the panel is the kind of duplicate that drifts.
 */
function panelMsgDoor(text, door, press) {
  drawDoor(document.getElementById("panelmsg"), text, door, "err", press);
  // **AND WHERE A PHONE ACTUALLY LOOKS.** `#panelmsg` is inside the drawer, which is SHUT on a phone - measured
  // on this page at 390x844 with the fix already in it: the sentence was in the panel and the screenshot showed
  // only the welcome card. So the same words go into the composer's own line, which is the slot this page
  // already uses for a refusal a person has to act on (`conversation.js` `say`, "a refusal is WORDS IN THE
  // COMPOSER, not a console line"), and which is `role="status"` so a screen reader hears it too. TWO SLOTS AND
  // NOT ONE, because they are two jobs: the composer's line is the notice, the panel's is the record that
  // survives whatever the conversation does with its own.
  drawDoor(document.getElementById("composermsg"), text, door, "", press);
}

/**
 * One sentence, at most one door and at most one press, in one slot. `panelMsg` writes text only, so a control
 * needs its own writer: setting `textContent` after appending an anchor would delete the anchor.
 *
 * TWO KINDS OF CONTROL AND THEY ARE NOT INTERCHANGEABLE (Xiaohu, 2026-10-29). A DOOR is an address the page sends
 * a person to, drawn as an `<a>` with an href he can also copy or open in another tab (`drawAnchor` below). A
 * PRESS is an act on the page he is already on - "retry", which dials the relay again - and it has nowhere to go,
 * so it is a `<button>` with no href (`drawPress` below). The failure this page must never have again is the one
 * where the only way out of it is a reload of the document.
 */
function drawDoor(slot, text, door, bad, press) {
  if (!slot) return;
  slot.textContent = text || "";
  if (bad) slot.className = bad;
  slot.hidden = false;
  drawAnchor(slot, door);
  drawPress(slot, press);
}

/**
 * THE ONE PRESS THAT STARTS THE ASKING AGAIN, AS A BUTTON AND NOT A LINK.
 *
 * It is the platform's own (`client/platform.relay.js` `absentAct` puts `askAgain` on the plan) and nothing here
 * knows what it does: a panel that knew would be a second owner of "who dials next". `type="button"`, so a page
 * that ever puts this slot inside a form is not handed a submit; the same `open` class the doors use, because it
 * is the same place on the page and the same job.
 */
function drawPress(slot, press) {
  if (!press || typeof press.label !== "string" || typeof press.press !== "function") return;
  var b = document.createElement("button");
  b.type = "button";
  b.className = "open";
  b.textContent = press.label;
  b.addEventListener("click", function () {
    press.press();
  });
  slot.appendChild(document.createTextNode(" "));
  slot.appendChild(b);
}

/** A DOOR, in the slot it was given: the address checked before it is used, and the press bound if it has one. */
function drawAnchor(slot, door) {
  if (!door || typeof door.href !== "string" || typeof door.label !== "string") return;
  if (!/^https?:\/\//.test(door.href)) return;
  var a = document.createElement("a");
  a.className = "open";
  a.href = door.href;
  a.textContent = door.label;
  // A DOOR MAY CARRY ITS OWN PRESS (2026-10-25, card t20261025-022128-934f): the platform's `pressDoor` binds
  // one so that the page's ONE navigation - `client/platform.relay.js` `leave`, with its once-guard and its
  // link stopped on the way out - runs on a person's press. The href STAYS, so the address is still copyable
  // and still opens in another tab; a door without a press (the 401's sign-in, the four 403s) behaves exactly
  // as it did, because following an href already IS a press.
  if (typeof door.press === "function") {
    a.addEventListener("click", function (event) {
      event.preventDefault();
      door.press();
    });
  }
  slot.appendChild(document.createTextNode(" "));
  slot.appendChild(a);
}
/**
 * WHAT JUST HAPPENED, ON THE PAGE YOU LAND ON.
 *
 * Deleting the session this page is SHOWING sends you home (see runPanelVerb), and a line written into
 * #panelmsg on the page you are leaving is never read. Measured in Chrome, 2026-10-01: deleting ANOTHER row
 * showed the line, deleting the current one showed nothing at all. So a notice that has to outlive a
 * navigation is not written into #panelmsg at all; it travels in the ADDRESS of the page that renders it,
 * which is the one thing a navigation here cannot lose: no storage that may be unavailable, no timer to lose
 * a race, and the page that shows the line is the page that was asked for.
 *
 * WHAT TRAVELS IS THE CHANGE AND NOTHING ELSE -- one line, 'deleted <name>' (runPanelVerb). The archive PATH
 * rode here until 2026-10-06 on the argument that it was the only record of where the conversation went, and
 * Xiaohu own rule is what replaced that argument: the path is the WARNING business, deleteWarning names it
 * BEFORE the act, and the record of where a conversation went is the file on disk.
 *
 * Read at load, drawn where a notice always goes, and then taken back OUT of the address -- a reload, a
 * bookmark or Back must not re-report a delete that happened once. The removal is best effort: if
 * replaceState is missing, the line is already on screen, which is the whole point, and the address keeps a
 * parameter only this code reads.
 */
var PANEL_MSG_PARAM = "panelmsg";
/**
 * WHERE THIS PAGE'S OWN HOME IS, for a move that leaves a session: `/` on the machine's own host, and
 * `/server/<id>/` on the relay (`client/platform.js` / `client/platform.relay.js` `appAddress`).
 *
 * *** THE RELAY HAS NO PAGE AT ITS ROOT, AND THESE TWO NAVIGATIONS USED TO SEND PEOPLE THERE (the owner,
 * 2026-11-06): "I deleted a session and the page that followed was the relay's generic document - Nothing is
 * served at this path". *** MEASURED on the deployed edge: `GET /?panelmsg=deleted%20x` is a 404 out of the
 * ASSET LAYER (`assets/404.html`; `/` is the front door's shell), while `/server/<id>/` is the
 * panel. So these were the ONE place in this file that spelled the machine's home instead of asking the
 * platform for it - every other move already asks (`settingsBack`, `platform.appAddress`), and the rule
 * is written where that function is: "WHERE THAT ADDRESS IS DIFFERS BY HOME AND NOWHERE ELSE DOES".
 *
 * A FUNCTION, and not the string built at each call site, because the composition (this page's own mount,
 * then the platform's rule) is what a test can pin: `tests/panel_home_address_test.ts`.
 */
function panelHomeAddress() {
  return platform.appAddress(deviceMount());
}
function panelNoticeHref(text) {
  return panelHomeAddress() + "?" + PANEL_MSG_PARAM + "=" + encodeURIComponent(text);
}
function panelNoticeFromAddress() {
  var search = (typeof location !== "undefined" && location.search) || "";
  var at = search.indexOf("?" + PANEL_MSG_PARAM + "=");
  if (at < 0) at = search.indexOf("&" + PANEL_MSG_PARAM + "=");
  if (at < 0) return "";
  var rest = search.slice(at + PANEL_MSG_PARAM.length + 2);
  var amp = rest.indexOf("&");
  if (amp >= 0) rest = rest.slice(0, amp);
  var text = "";
  try {
    // '+' IS A SPACE in a form-encoded query string, and it is matched with a character CLASS rather than an
    // escaped plus. A class has no escape to lose, and that matters here: this string is interpolated into
    // TWO template literals, and one of them (home_page.ts) is PLAIN rather than String.raw, so it eats a
    // backslash. Measured 2026-10-01: + reached the browser as + and EVERY page died with
    // 'Invalid regular expression: /+/g: Nothing to repeat' -- a page that does not run at all.
    text = decodeURIComponent(rest.replace(/[+]/g, " "));
  } catch {
    text = "";
  }
  if (!text) return "";
  try {
    if (typeof history !== "undefined" && history.replaceState) {
      history.replaceState(null, "", location.pathname);
    }
  } catch { /* the address keeps it; the notice is on screen either way */ }
  return text;
}
// AT LOAD, and here rather than at the end: the panel's markup is ABOVE the script on both pages
// (panelHtml, web_page_html.ts), so #panelmsg is already there to write into.
var panelLandedWith = panelNoticeFromAddress();
if (panelLandedWith) panelMsg(panelLandedWith, false);
/**
 * THE SPANS A TIME IS READ IN (card t20261106-151226-dd52): minutes under an hour, hours under a day, days
 * under a month - and past a month a DATE, because 20763 days and 498327 hours are numbers nobody reads.
 * The unit follows the READER, never the arithmetic.
 */
/**
 * A WALL-CLOCK INSTANT THIS PAGE MAY MEASURE FROM, or null when the record carries none.
 *
 * AN ABSENT TIMESTAMP IS NOT TIME ZERO, and this function is the whole of that rule. Every field this
 * chrome turns into a duration is OPTIONAL on the wire: a row's last activity (registry.list answers 0 for
 * a conversation it has no mtime for), and the instant a state began - which a snapshot row cannot carry at
 * all, because the machine says a transition once, in a frame. A missing one arrives as undefined, or as
 * the 0 a caller writes when it has no instant to pass, and Date.now() - 0 is 1970: on 2026-11-06 the
 * owner opened an old session and read "parked · waiting for 498327h", which is 20763 days before 1970
 * printed as a duration.
 */
/** The date part, in this reader's own zone: how a span past a month is said. */
/** 1 minute, 4 minutes - never 1 minutes. */
/**
 * A SPAN, AS THE WORDS FOR IT: `{ dated: false, words: "less than a minute" | "4 minutes" | "5 hours" |
 * "3 days" }`, or `{ dated: true, words: "2026-10-19" }` - or NULL when there is no instant to measure
 * from (instantAt above).
 *
 * ONE LADDER FOR EVERY DURATION THIS CHROME PRINTS, so two renderers cannot disagree about what a day is.
 * The readers word the rest themselves: a row's last activity says "4 minutes ago", a parked state says
 * "waiting for 4 minutes" - and `dated` is what stops either of them writing "waiting for 2026-10-19".
 */
/**
 * LAST ACTIVITY in the words a person reads at a glance: how long ago, never a timestamp - and NOTHING at
 * all for a row that has never been written, which is what an absent `at` means. 1970 is not an answer to
 * "when did somebody last use this".
 *
 * From w.at, the conversation file's mtime on the server (registry.list), which is the same number the CLI
 * orders a /resume list by. Reading the clock HERE rather than in the payload is deliberate: the number
 * is a fact and the phrase is a rendering, so a page left open for an hour redraws with the right words
 * instead of a stale sentence the server decided.
 */
/**
 * What DELETE does, said before it happens.
 *
 * Not a bare "are you sure": the reason this verb is safe to offer at all is that it ARCHIVES, so the
 * confirmation says where the archive goes. A person who reads this knows both that it is destructive and
 * that it is undoable, which is the only honest version of the question.
 */
/**
 * WHEN THE SESSION BEGAN, in short absolute words — the stable identity a person needs now that a NAME is
 * not unique: two rows called 'fix the flaky test' are told apart by when each one started.
 *
 * ABSOLUTE and not relative, which is since()'s job right above it: a relative phrase for a creation time
 * reads as recency, so '3m ago' next to '3m ago' says nothing about which row is older. The clock alone
 * when it began today (both rows are then obviously today's), the date as well before that.
 *
 * Read from the clock HERE for the same reason since() is: the payload carries a number, the rendering
 * belongs to the page, and a page left open across midnight redraws with the right answer.
 */
/**
 * THE LIFECYCLE VERBS, from the panel: /stop and /delete.
 *
 * Both have been in the server since d11f5de and NEITHER was reachable from a page until now — the only
 * control the page had was the stop BUTTON on the conversation page, which sends an interrupt and is a
 * different verb entirely.
 *
 * **CLEAR AND FORGET ARE BOTH GONE** (2026-10-01), and they were the two halves of ONE act — leave
 * this conversation, keep its record — spelled twice because a conversation was a DIRECTORY's: forgetting
 * dropped the row and opening the folder brought the conversation back, and clearing emptied one in place
 * for somebody who wanted to keep talking in it. A session is created rather than opened, so "start me a
 * new one" is what somebody who wanted clear actually wants, and delete is what delete says.
 *
 * ONE path for both so they cannot drift: same POST, same 401 handling, same immediate refresh instead
 * of waiting for the next redraw.
 */
/**
 * WHAT A DELETE IS ABOUT TO DO, in the confirmation — and it names the row by its NAME, which is TEXT,
 * while the verb that follows is keyed by the id (/session/<id>/delete). TWO SESSIONS MAY SHARE A NAME, so a
 * warning that identified the row BY its name would be a warning about the wrong session: this one tells
 * you what the act will do, and the act itself is never ambiguous.
 */
/** What a delete loses, in the one sentence the card shows. It was the body of a `confirm()` string; the
 *  words are the same, and the two-line break the OS dialog needed is gone with it. */
function deleteLoss(w) {
  return "Its conversation is archived — nothing said is lost." +
    // SAID WHEN IT IS TRUE. A running agent is STOPPED by a delete, because the session it was the agent
    // of is gone; that is the half of the act a person cannot see from the warning.
    (w.running ? " Its agent is running and will be stopped." : "");
}
function deleteWarning(w) {
  return "Delete " + w.title + " - its conversation is archived, and nothing said is lost.";
}
function runPanelVerb(verb, w) {
  // RENAME IS NOT A LIFE-CYCLE VERB, so it is handled here and goes no further: the DIALOG opens, and SAVING
  // is the request. The menu closes on the way in -- otherwise it sits under the scrim, and a menu you can
  // see and cannot press is worse than no menu.
  //
  // THE ROW IS NOT TOUCHED while it is open: panelRow keeps drawing the name, because what is being edited is
  // a dialog over the page rather than a box inside the row (renameBody says why).
  if (verb === "rename") {
    panelRenaming = w.id;
    panelRenameText = w.title;
    panelMenuFor = null;
    drawPanel(panelRowsSeen, panelCurrentSeen);
    openRenameModal();
    return;
  }
  if (verb === "rename-save") {
    // THE ROW COMES FROM THE STATE, not from a closure: the dialog is built ONCE and outlives every row, so
    // the row being renamed is whatever panelRenaming says at the moment Save is pressed -- and the ID is what
    // the POST is keyed by, never the name (panelRename).
    if (panelRenaming !== null) panelRename(renameTarget(), panelRenameText);
    return;
  }
  if (verb === "rename-cancel") {
    panelRenaming = null;
    panelRenameText = "";
    panelMenuFor = null;
    closeRenameModal();
    drawPanel(panelRowsSeen, panelCurrentSeen);
    return;
  }
  // THE MODEL, and it is the RENAME path a second time on purpose: a DIALOG over the page rather than a
  // control in the row, and SAVING is the request. The menu shuts on the way in, because a menu left up
  // would sit under the scrim -- and the row is not touched while it is open.
  //
  // WHAT IT DOES NOT DO, in the file rather than only in the dialog: it does NOT change what this session
  // is running on now. An open agent provider is fixed for its life (loom/worker/agent.ts) and setModel does
  // not touch it; what it writes is the choice the session NEXT START is built with (registry.ts).
  if (verb === "model") {
    panelModelFor = w.id;
    // WHERE THE DIALOG STARTS: on the choice this session already has, so the marked candidate is the
    // truth about it, and Save without a pick is a no-op rather than a surprise.
    panelModelSpec = w.chosenModel || "";
    panelModelMsg = "";
    panelModelChoices = null;
    // AND THE DEFAULT'S NAME GOES WITH THEM: it arrives with that list, so a name left from an earlier open
    // is a name about another machine state -- the one thing the marks may never be drawn from.
    panelModelDefault = "";
    panelMenuFor = null;
    drawPanel(panelRowsSeen, panelCurrentSeen);
    openModelModal();
    loadModelChoices();
    return;
  }
  if (verb === "model-save") {
    if (panelModelFor !== null) panelModelSave(panelModelSpec);
    return;
  }
  if (verb === "model-cancel") {
    panelModelFor = null;
    panelModelMsg = "";
    closeModelModal();
    drawPanel(panelRowsSeen, panelCurrentSeen);
    return;
  }
  // **THE CARD ASKS, NOT THE BROWSER** (2026-12-05): `confirm()` was the one press on this page that opened
  // an OS dialog - the browser type, the browser words, a `Cancel`/`OK` pair in blue - over a page whose
  // every other destructive press asks in the page one card. It was left behind when the other four moved
  // (2026-11-28) because this one is the ROW menu verb rather than a form submit, and nothing pointed at it.
  // **ASKING AND DOING ARE TWO FUNCTIONS** (2026-12-05): this branch used to OPEN the card and then be
  // called again by the card's own act to do the work, with a third `asked` argument to tell the two
  // apart. That argument was the sign that one function was doing two jobs: a menu press ASKS, and the
  // card's answer DOES. They are `askDelete` and `doPanelVerb` now, and the flag is gone.
  if (verb === "delete") {
    askDelete(w);
    return;
  }
  return doPanelVerb(verb, w);
}

/** ASK, THEN DO: the card is the question and `doPanelVerb` is the answer, so the two are two functions
 *  and nothing has to tell them apart (2026-12-05). */
function askDelete(w) {
  dialogConfirm({
    title: "delete " + w.title,
    loss: deleteLoss(w),
    label: "delete",
    act: function () {
      dialogClose();
      return doPanelVerb("delete", w);
    },
  });
}

/** THE DOING: one POST for a verb, and what the page says and does when it answers. The ASKING is
 *  `askDelete` - a menu press asks, the card's answer does, and they are two functions because they are
 *  two jobs (2026-12-05). */
async function doPanelVerb(verb, w) {
  // STOPPING TAKES TIME -- an agent process has to be torn down -- so the control grays the moment it is
  // pressed, and is drawn from panelStopping so the three-second redraw keeps it grayed rather than resetting
  // it to a control that looks ready.
  if (verb === "stop" || verb === "delete") {
    panelStopping = w.id;
    drawPanel(panelRowsSeen, panelCurrentSeen);
  }

  var res = await authedFetch("/session/" + encodeURIComponent(w.id) + "/" + verb, {
    method: "POST",
  });
  // A 401 here is a lost cookie, exactly as in a refresh: authedFetch renews the session and repeats the
  // request, and null means the door is taking over - so there is no body to read either way.
  if (res === null) {
    panelStopping = null;
    return;
  }
  var r = {};
  try {
    r = await res.json();
  } catch {
    r = {};
  }
  if (verb === "stop") {
    panelStopping = null;
    panelMenuFor = null;
    // BACK TO THE PICKER when the agent you stopped is the one THIS page is watching. A conversation page
    // whose agent is gone is a dead end: the socket is shut, the input box sends into nothing, and the panel
    // is the only way on. Stopping ANOTHER row's agent leaves you where you are, because nothing you are
    // looking at changed.
    if (r.stopped && w.id === panelCurrentSeen) {
      // THE SAME ADDRESS THE DELETE USES, for the same reason: on the relay, `/` is nobody's page
      // (panelHomeAddress above carries the measurement).
      location.href = panelHomeAddress();
      return;
    }
    panelMsg(
      r.stopped
        ? "stopped " + w.title + " — the conversation is kept"
        : w.title + " was not running",
      false,
    );
  } else {
    panelStopping = null;
    if (!r.ok) {
      panelMsg("could not delete " + w.title, true);
      return;
    }
    // ONE LINE, AND NOT THE WARNING OVER AGAIN (Xiaohu, 2026-10-06): "when we delete a session, no need to
    // leave a long message on the side panel. the side panel is not the log." The archive's file name, its
    // path and the pruned run folders are a WARNING, and deleteWarning says all three BEFORE the act, in the
    // confirmation this press has just answered. What is left to report afterwards is what CHANGED: this
    // session is gone. Where the conversation went is a fact about the FILE, and the file is where it is kept.
    var said = "deleted " + w.title;
    panelMsg(said, false);
    // DELETING THE SESSION THIS PAGE IS SHOWING leaves the page pointing at a row that no longer exists,
    // and its socket would fail to open. Going home is the only coherent answer -- and the line above is
    // written into a page that is about to be thrown away, so the notice goes home in the ADDRESS of the
    // page we are going to instead (panelNoticeHref, above).
    if (w.id === panelCurrentSeen) {
      panelMenuFor = null;
      location.href = panelNoticeHref(said);
      return;
    }
  }
  refreshPanel(panelCurrentSeen);
}
/**
 * SAVE A RENAMED ROW: one POST, keyed by the ID.
 *
 * **THE NAME IS NEVER A KEY**, and this is where that would be easiest to break: the URL carries the session
 * id, the body carries the name, and nothing is ever looked up by what a person called something. Two
 * sessions may share a name precisely because of it.
 *
 * AN EMPTY BOX IS A REQUEST AND NOT A MISTAKE: it clears the override and the row goes back to the name its
 * own first request gives it. So the box is sent as it stands — no trimming here, the server owns the
 * normalize-and-clamp rule and a second copy of it in the page would be a second rule.
 *
 * The edit closes FIRST, whatever happens next: the request can fail, and a dialog left standing over a name
 * that was already saved is a screen you cannot get out of on a phone.
 */
async function panelRename(w, text) {
  // THE DIALOG CLOSES FIRST, with the state, whatever happens next: the request can fail, and a dialog left
  // standing over a name that was already saved is a screen you cannot get out of on a phone.
  panelRenaming = null;
  panelRenameText = "";
  closeRenameModal();
  var res;
  try {
    res = await authedFetch("/session/" + encodeURIComponent(w.id) + "/rename", {
      method: "POST",
      body: JSON.stringify({ name: text }),
    });
  } catch (e) {
    panelMsg("could not rename: " + (e && e.message ? e.message : e), true);
    drawPanel(panelRowsSeen, panelCurrentSeen);
    return;
  }
  if (res === null) return;
  var r = await res.json();
  if (!r.ok) {
    panelMsg("could not rename " + w.title + ": " + (r.reason || "refused"), true);
    drawPanel(panelRowsSeen, panelCurrentSeen);
    return;
  }
  refreshPanel(panelCurrentSeen);
}
/**
 * THE SESSION'S RENAME, ASKED IN THE PAGE'S ONE DIALOG (dialogOpen, in the block further down this file).
 *
 * **WHY A DIALOG AND NOT A BOX IN THE ROW.** The box was in the row, focused, holding the right value, and
 * UNREADABLE: Chrome and Safari both painted the row as a name-shaped field containing a bare "...". Nothing was
 * missing from the DOM -- the field had inherited text-overflow:ellipsis and white-space:nowrap from the .blockmain .name
 * span it was nested in (both are INHERITED properties), so a value wider than the field was painted as the
 * ellipsis alone. That is a bug no DOM test can see and a screenshot sees at once, and the fix is to stop nesting
 * the field: the card's parent is <body>.
 *
 * **BUILT LAZILY, ONCE.** Once, because a rebuild per rename would throw away the node the browser is about to
 * focus; lazily, because <body> is then guaranteed to exist -- this string is inlined into two pages, and a page
 * that never renames should not carry a dialog in its DOM at all.
 *
 * **AND THE WAYS OUT ARE THE CARD'S, WHICH ARE EVERY DIALOG'S**: cancel, and save. Escape is the cancel too, as it
 * is in every other card -- the block at dialogOpen says why that is a reversal of this dialog's own 2026-10-02 rule.
 * A PRESS ON THE BACKDROP IS NOT ONE (the owner, 2026-11-29): it does nothing at all, in every card, and dialogBuild
 * says where that is decided. ENTER FOLLOWS SAVE, with the IME guard both composers use: an IME's own Enter chooses a
 * word, it is not a save.
 */
var panelRenameEls = null;
/**
 * THE ROW THIS DIALOG IS RENAMING, from the id the state holds.
 *
 * The ID and never the name: two sessions may share a name, the POST is keyed by the id (panelRename), and a
 * dialog built once cannot close over the row it was opened for -- so the row is looked up when it is needed.
 */
function renameTarget() {
  for (var i = 0; i < panelRowsSeen.length; i++) {
    if (panelRowsSeen[i].id === panelRenaming) return panelRowsSeen[i];
  }
  // A ROW THAT LEFT THE LIST under an open dialog: the id is still there to key the request by, and there is
  // no name left to print in a failure message.
  return { id: panelRenaming, title: "" };
}
/**
 * THE DIALOG'S BODY: one field, built on the first rename and reused for every one after it.
 *
 * THE FIELD IS OUT OF THE ROW AND OUT OF #panel ENTIRELY, and that half of this is measured (Xiaohu, 2026-10-02):
 * .blockmain .name carries text-overflow:ellipsis and white-space:nowrap, BOTH INHERITED, so a box nested inside that span
 * painted as the ellipsis ALONE -- in the DOM, focused, holding the right value, and unreadable. The card's parent
 * is <body>, so nothing above this field can set its font, its width or its overflow again.
 *
 * THE ID IS LOAD-BEARING, not decoration: SHELL_CSS's phone query names #renamebox to give this field the 16px
 * that stops iOS zooming the page when it is focused. A CLASS would lose to the card's own rule for it, which is
 * why that invariant is spelled with ids everywhere on this page (#in, #renamebox).
 */
function renameBody() {
  var wrap = document.createElement("div");
  wrap.className = "renamefield";
  var box = document.createElement("input");
  box.setAttribute("id", "renamebox");
  box.className = "rename";
  box.type = "text";
  box.autocomplete = "off";
  box.spellcheck = false;
  // NAMED BY THE CARD'S TITLE, which is the words this dialog says out loud ("session name").
  box.setAttribute("aria-labelledby", "dialogtitle");
  // THE TYPED TEXT IS HELD OUT HERE, as it was when this was a box in the row: SAVE reads it without reading the
  // DOM. The redraw is paused while the dialog is open (refreshPanel), so nothing rebuilds the field under the
  // caret either.
  box.oninput = function () {
    panelRenameText = box.value;
  };
  box.onkeydown = function (e) {
    // An IME's own Enter is not a save: the same 229 guard both composers use.
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === "Enter") {
      e.preventDefault();
      runPanelVerb("rename-save", null);
    }
  };
  wrap.appendChild(box);
  return { body: wrap, box: box };
}

/** Opens it on the row the state names, holding that row's name, with the field focused and selected. */
function openRenameModal() {
  if (!panelRenameEls) panelRenameEls = renameBody();
  var box = panelRenameEls.box;
  box.value = panelRenameText;
  dialogOpen({
    kind: "rename",
    title: "session name",
    body: panelRenameEls.body,
    label: "save",
    run: function () {
      runPanelVerb("rename-save", null);
    },
    cancel: function () {
      runPanelVerb("rename-cancel", null);
    },
  });
  // FOCUS AND SELECTION, so a rename can start by typing -- DEFERRED by a tick, because the node has to be IN the
  // document before a browser will focus it.
  setTimeout(function () {
    box.focus();
    box.select();
    // AND THE HEAD OF THE NAME, NOT THE TAIL. select() leaves the END of the selection focused, so for a name wider
    // than the field the browser scrolls the field to show the LAST of it -- measured in Chrome 2026-10-02 on this
    // dialog: a 258px field holding "open the readme.md of the loom project" sat at scrollLeft 78 (14px, desktop)
    // and 124 (16px, a phone), so the screenshot showed the name's tail. The head is what tells two similar names
    // apart, and it is the half the ROW truncates with its ellipsis, so this is the half that was missing. One
    // line, and a no-op for a value that already fits.
    box.scrollLeft = 0;
  }, 0);
}

/** Shuts it WITHOUT clearing the state: every caller clears panelRenaming in the same breath, those being the two
 *  halves of one act -- a dialog left open over a name already saved is the worse half to forget. */
function closeRenameModal() {
  if (dialogIs("rename")) dialogClose();
}
/**
 * THE SESSION MODEL DIALOG: the row menu own item, and the only place a single session model is chosen
 * (Xiaohu, 2026-10-11: the middle path -- a session may name its own model, and it takes effect at that
 * session NEXT START). The settings page keeps being the DEFAULT for new sessions, and stays the only place
 * that changes it: nothing here writes the config file, it writes ONE session choice.
 *
 * **TWO MARKS AND ONE SENTENCE, AND THAT IS THE WHOLE OF THE WORDS** (card t20261109-101443-b052, and the
 * owner's rule twice: "I want the page to stay simple, not too much text"). The candidate whose spec this
 * session's next start is built with carries 'chosen'; the one it is ON NOW carries 'running', a fact that
 * comes ONLY from the machine (registry.ts runningModel, absent for a session with no worker -- never the
 * choice, never a resolution). When the two are different models, ONE line says it: "Running X - switches to
 * Y at its next turn."; when they are the same model there is no line and one mark, because there is one fact
 * to report; and when nothing is running there is no line at all.
 *
 * IT SAID 'in force' ON THE CHOICE, which was the bug: the choice is the string the NEXT start is built with
 * (registry.ts chosenModel), so after a change had landed the dialog wrote 'in force' on the new pick while
 * the agent still ran the old model. A dialog that manufactures the confusion it exists to prevent is worse
 * than no dialog.
 *
 * **THE CHILD-AGENT CAVEAT IS DOCUMENTED HERE AND NOT IN THE DIALOG**, deliberately: it is true and it is
 * worth knowing -- a child agent may carry a provider of its own (startWorker.agent takes one,
 * tests/subagent_provider_test.ts), so what a session model decides is the ROOT and any child that names none
 * -- but it is a fact about the FEATURE rather than about the one turn this dialog is over, and the modal's
 * business is what this session will run and when.
 *
 * **AND THE BOUNDARY IS THE TURN, NOT A RESTART** (measured: tests/loombot_model_handover_test.ts - setModel
 * hands the choice down the tree and adoptModelAtNextTurn takes it at the worker's next turn, so a session
 * that never restarts still switches). That is why modelWords() says 'next turn' for a session that is
 * running, and the card's own sentence - 'Applies the next time this session starts.' - for one that is not,
 * where it is exactly true.
 *
 * **WHERE THE CANDIDATES COME FROM.** GET /apis/provider -- the SAME state the settings page draws its list
 * from (provider_api.ts describe(), which reads the config file on the SERVER). The page never reads
 * ~/.loom/config.json, and a candidate is a SPEC in the file own spelling: the entry NAME, which is exactly
 * what the config file default carries and what a start resolves (registry.setModel validates through the same
 * resolveProvider, the same function a start uses, so a spec that passes here is a spec that starts).
 *
 * **THE MACHINE DEFAULT IS A CANDIDATE**, as the empty spec: setModel with no spec clears the choice, so a
 * session can go back to what every other session runs on. Without it a pick would be permanent.
 *
 * BUILT LAZILY, ONCE, and appended to the END of <body>, exactly like the rename dialog and for the same
 * reasons (nothing above it can size it, there is no z-index anywhere on this page, and a page that never
 * opens it carries no dialog). THE .shut CLASS IS THE CLOSED STATE, as there.
 */
var panelModelFor = null;
var panelModelSpec = "";
var panelModelChoices = null;
/**
 * THE ENTRY NAME THE MACHINE DEFAULT RESOLVES TO, from the same GET the candidates come from
 * (`state.running.spec`). It is what the "" candidate stands for, so the default can be COMPARED with what a
 * session is running on like any other candidate -- without it, the one row a page cannot name would be the
 * one row it could never mark. Empty until the answer arrives, and empty is read as "cannot compare", never
 * as "the default is nothing".
 */
var panelModelDefault = "";
var panelModelMsg = "";
var panelModelEls = null;
/**
 * THE ROW THIS DIALOG IS FOR, from the id the state holds -- the same lookup renameTarget makes, and for the
 * same reason: the dialog is built once and outlives every row drawPanel rebuilds.
 */
function modelTarget() {
  for (var i = 0; i < panelRowsSeen.length; i++) {
    if (panelRowsSeen[i].id === panelModelFor) return panelRowsSeen[i];
  }
  // A ROW THAT LEFT THE LIST under an open dialog: the id is still there to key the request by.
  return { id: panelModelFor, title: "" };
}
/**
 * WHAT THIS DIALOG SAYS ABOUT WHEN THE PICK LANDS: ONE SENTENCE, and it is the whole of the mechanism
 * (Xiaohu, 2026-11-09: "I want the page to stay simple, not too much text").
 *
 * IT WAS THREE SENTENCES, and two of the three were answering questions the marks already answer: that
 * nothing running moves is now shown by the running mark and the one line under the list, and the child-agent
 * caveat was a note about the FEATURE, which belongs in its documentation rather than in a modal about one
 * session's next turn.
 *
 * **THE WORD 'TURN' AND NOT 'START', because the two cases really are different** (measured,
 * `tests/loombot_model_handover_test.ts`: a choice made for a RUNNING session is adopted at its next turn -
 * `setModel` hands it down, `adoptModelAtNextTurn` takes it before the first call of the turn - so a session
 * that never restarts still switches). A dialog saying 'when this session starts again' would therefore be
 * wrong about exactly the case it is open over. A session that is NOT running has no turn until it starts
 * again, which is the card's own sentence, verbatim and true there.
 */
function modelWords() {
  return modelRunningName()
    ? "Applies from this session's next turn."
    : "Applies the next time this session starts.";
}

/**
 * WHAT THIS SESSION IS ON NOW, off the row the MACHINE drew (`registry.ts` `runningModel`): present only
 * while a worker holds it, and ABSENT for a closed session -- whose `model(id)` is what a restart WOULD use,
 * which is not a running fact and must never be drawn as one.
 *
 * Read off the row every time it is asked for, never cached here: `drawPanel` replaces `panelRowsSeen` under
 * an open dialog, and a copy taken at open is how a mark comes to describe a session that has since stopped.
 */
function modelRunningName() {
  var row = modelTarget();
  return row && row.runningModel ? row.runningModel : "";
}
/**
 * THE ENTRY NAME A CANDIDATE STANDS FOR. Every candidate but one is already a name; the "" one is the MACHINE
 * DEFAULT, and its name is the entry the default resolves to (`panelModelDefault`, off the same GET). Empty
 * when that answer has not arrived, which callers read as "there is no name to say".
 */
function modelSpecName(spec) {
  return spec || panelModelDefault;
}
/**
 * THE TWO MARKS, ONE FACT EACH.
 *   chosen   the PICK: the string this session's next start is built with (`chosenModel`).
 *   running  what it is ON NOW, and only when the machine says so (`runningModel`).
 *
 * WHEN BOTH ARE TRUE OF ONE ROW THEY ARE ONE MARK, because on that row there is ONE fact to report: the card
 * asks for one mark and no line in the agreeing case, and two words saying the same thing is exactly the
 * length the owner asked to remove. The word is then 'chosen', which is what the candidate is FOR -- and it
 * happens to be what is running.
 */
function modelMarks(spec) {
  var running = modelRunningName();
  var chosen = spec === panelModelSpec;
  // THE AGREEMENT IS DECIDED FOR THE WHOLE LIST, not per row, because two rows can name ONE model: a pick of
  // 'the machine default' is the entry the default resolves to, so a session running that entry has agreed
  // with its pick even though the two candidates are spelled differently. Deciding it per row would mark the
  // default as chosen and its own entry as running -- two marks, two rows, one model.
  var agree = !!running && modelSpecName(panelModelSpec) === running;
  return {
    chosen: chosen,
    // AND A POSITION IS NOT A MODEL: the "" candidate means 'the machine default', which is a place in this
    // list rather than a model, so it is never marked running. When the default IS what runs, that is the
    // agreement above and the pick's own mark says it -- and when the default has moved under a running
    // session, the row that carries the running name is the entry, which has a name to mark.
    running: !!running && !agree && spec !== "" && spec === running,
  };
}
/** ONE CANDIDATE, AS A ROW (owner, 2026-12-02: 模型选择器我觉得是不是也应该合并row？能给row加一个可选的role吗？). It was its own
 * button with a grid inside it; it is the product row now, and the two things a radio needs are the row's own
 * optional fields: `role` writes the ARIA role on the press, and `checked` writes `aria-checked`.
 */
function modelChoice(spec, name, meta) {
  // THE PICK AND WHAT IS RUNNING, in one word each: a class draws it and the word says it, because colour
  // alone is not something a screen reader can hear (`modelMarks` says when they are one mark).
  var marks = modelMarks(spec);
  // THE MODEL ROW IS A BLOCK (owner, 2026-12-04: the row pattern is the product block). Its title is the
  // model name at the row size, its right-hand slot is the check, and its body is the facts line. There is
  // no left-hand mark and no action line, which is what `titleL: null` and `acts: null` say.
  // **THE PRESS IS THE BLOCK'S OWN `onclick`** (2026-12-05): the row's press is an ACTION, so the component
  // draws a button and the handler goes in through the prop - no `href: ""` and no reaching for the child
  // afterwards to hang a listener on it.
  var drawn = Block({
    // A MODEL'S NAME IS WHAT A PERSON IS CHOOSING BETWEEN, so it wraps rather than being cut (owner, 2026-11-26).
    title: Title({ size: "row", wrap: true, children: name }),
    titleL: null,
    // **BOTH FACTS ARE MARKED, AND EACH SAYS WHICH IT IS** (owner, 2026-12-08: 只要把当前的模型和选中模型都highlight出来,
    // 可是只有选中模型有check). The check is the PICK; what the session is ON NOW was a dashed hairline nobody could
    // read at a glance, so it is a word in the same slot - and when the two are one model, `modelMarks` already
    // collapses them to one mark, so a row never says both.
    right: marks.chosen ? String.fromCharCode(10003) : marks.running ? "in use" : null,
    body: meta,
    acts: null,
    onclick: function () {
      panelModelSpec = spec;
      drawModelChoices();
    },
    role: "radio",
    checked: marks.chosen,
    className: "modelopt" + (marks.chosen ? " chosen" : "") +
      (marks.running ? " running" : ""),
  });
  // THE SPEC IS ON THE PRESS, which is the element a person clicks and the one the tests ask for by that name.
  var press = drawn.children[drawn.children.length - 1];
  if (press) {
    press.setAttribute("data-spec", spec);
    // AND THE RADIO'S STATE IS THE PRESS'S, because the press is what a reader lands on (the row carries it too, for a
    // caller that asks the row).
    press.setAttribute("role", "radio");
    press.setAttribute("aria-checked", marks.chosen ? "true" : "false");
  }
  drawn.setAttribute("data-spec", spec);
  drawn.title = spec
    ? "Run this session on " + name + " from its next turn"
    : "Go back to the model new sessions run on, from this session next turn";
  // THE KIND IS THE BLOCK CLASS (2026-12-04): passed as className.
  // THE PICK IS HELD OUT HERE, not read back off the DOM: the list is rebuilt to move the mark, and Save
  // reads the state rather than the node -- the rule the rename dialog field follows for the same reason.
  return drawn;
}
/** THE CANDIDATES, redrawn whenever the answer arrives or the pick moves. */
function drawModelChoices() {
  if (!panelModelEls) return;
  panelModelEls.note.textContent = modelWords();
  var box = panelModelEls.list;
  box.textContent = "";
  box.appendChild(modelChoice(
    "",
    "the machine default",
    "what new sessions run on - clears this session own choice",
  ));
  if (panelModelChoices === null) {
    var wait = document.createElement("div");
    wait.className = "modelwait";
    wait.textContent = "reading the configured models...";
    box.appendChild(wait);
    return;
  }
  if (!panelModelChoices.length) {
    var none = document.createElement("div");
    none.className = "modelwait";
    none.textContent = "no model is configured yet: add one on the settings page";
    box.appendChild(none);
    return;
  }
  for (var i = 0; i < panelModelChoices.length; i++) {
    var e = panelModelChoices[i];
    // THE SAME THREE FACTS THE SETTINGS PAGE SHOWS PER ROW (protocol, model, endpoint), because that is
    // what tells two entries apart; the NAME is the value, and it is what the file's default carries.
    var meta = e.protocol + (e.model ? " · " + e.model : " · no model saved");
    if (e.baseUrl) meta = meta + " · " + e.baseUrl;
    box.appendChild(modelChoice(e.name, e.name, meta));
  }
}
/**
 * THE LIST, ASKED FOR THROUGH THE ROUTE THE SETTINGS PAGE ASKS: GET /provider.
 *
 * A 401 IS NOT THIS DIALOG BUSINESS: authedFetch renews the device session and repeats, or takes the page
 * to the door (null), and either way there is nothing to draw here.
 */
async function loadModelChoices() {
  var res = null;
  try {
    res = await authedFetch("/apis/provider");
  } catch {
    res = null;
  }
  if (res === null) return;
  var state = null;
  try {
    state = await res.json();
  } catch {
    state = null;
  }
  // AN EMPTY LIST IS A STATE AND NOT A FAILURE: a machine with nothing configured shows the machine default
  // and the sentence that says where to add one.
  panelModelChoices = (state && state.saved) || [];
  // THE MACHINE DEFAULT'S OWN NAME, from the same answer: the "" candidate stands for an entry like any
  // other, and this is what lets a session that runs on it be marked as running rather than left blank. The
  // resolver spells it in `running.spec` and the name is the part before the first colon (`specEntryName`).
  panelModelDefault = specEntryName(state && state.running ? state.running.spec : "");
  drawModelChoices();
}
/** THE BODY THE CARD HOLDS: who this session is, the promise it makes, the candidates, the one line that explains
 *  a difference, and the refusal line. Built on the first press and reused for every one after it -- the card
 *  itself is dialogOpen's, and what is here is what a model pick is made of. */
function modelBody() {
  var body = document.createElement("div");
  body.className = "modelpickbody";
  var who = document.createElement("div");
  who.className = "modelwho";
  var note = document.createElement("p");
  note.className = "modelnote";
  // **THE LINE THAT EXPLAINED A DIFFERENCE IS DELETED** (owner, 2026-12-08: 我觉得下面不需要文字描述): `modelRunLine`
  // said in a sentence what the two marks now say on the rows, and it was the longest thing in a card whose
  // other words are a name and its facts.
  var list = document.createElement("div");
  list.className = "modellist";
  list.setAttribute("role", "radiogroup");
  list.setAttribute("aria-label", "models");
  // WHAT A REFUSAL SAYS. IN THE CARD, and not in #panelmsg behind it: the server's own sentence arrives here
  // (panelModelSave), and the card stays up so another candidate can be picked.
  var msg = document.createElement("p");
  msg.className = "modelmsg";
  body.appendChild(who);
  body.appendChild(note);
  body.appendChild(list);
  body.appendChild(msg);
  return { body: body, list: list, note: note, who: who, msg: msg };
}
/** Opens it on the row the state names, with the choice it already has and the promise it makes. */
function openModelModal() {
  if (!panelModelEls) panelModelEls = modelBody();
  var row = modelTarget();
  panelModelEls.who.textContent = row.title ? "this session: " + row.title : "";
  // THE SENTENCE AND THE LINE ARE NOT WRITTEN HERE, and it is not tidiness: they are functions of the same two
  // facts as the marks, so they are drawn where the marks are drawn (drawModelChoices, called below) and cannot
  // describe a candidate list as it was one press ago.
  showModelMsg();
  dialogOpen({
    kind: "pick",
    title: "session model",
    body: panelModelEls.body,
    label: "save",
    run: function () {
      runPanelVerb("model-save", null);
    },
    cancel: function () {
      runPanelVerb("model-cancel", null);
    },
  });
  drawModelChoices();
}
/** Shuts it WITHOUT clearing the state: every caller clears panelModelFor in the same breath. */
function closeModelModal() {
  if (dialogIs("pick")) dialogClose();
}
/** The refusal line, drawn or emptied. The words are the server's, never this file's. */
function showModelMsg() {
  if (!panelModelEls) return;
  panelModelEls.msg.textContent = panelModelMsg;
  panelModelEls.msg.className = panelModelMsg ? "modelmsg err" : "modelmsg";
}
/**
 * SAVE: ONE POST, keyed by the session ID and never by the name (two sessions may share a name), carrying
 * the SPEC.
 *
 * **THE DIALOG CLOSES ONLY ON SUCCESS.** A refusal comes back as the answer reason field, which routes.ts fills with
 * registry.setModel's own message -- the resolver sentence, naming what was asked for and what the file
 * does have -- and it is shown IN the dialog, which stays up with the list still in it. A dialog that shut
 * on a refusal would leave a row reading what it read before and no way to tell why, and a silent no-op is
 * exactly what this card forbids.
 *
 * THE PANEL LINE, on success, says what changed and WHEN, because the row itself cannot: a running session
 * still runs on what it runs on.
 */
async function panelModelSave(spec) {
  var row = modelTarget();
  var res = null;
  try {
    res = await authedFetch("/session/" + encodeURIComponent(row.id) + "/model", {
      method: "POST",
      body: JSON.stringify({ spec: spec }),
    });
  } catch (e) {
    panelModelMsg = "could not set the model: " + (e && e.message ? e.message : e);
    showModelMsg();
    return;
  }
  if (res === null) return;
  var r = {};
  try {
    r = await res.json();
  } catch {
    r = {};
  }
  if (!r.ok) {
    panelModelMsg = r.reason || "the model was refused";
    showModelMsg();
    return;
  }
  closeModelModal();
  panelModelFor = null;
  panelModelMsg = "";
  panelMsg(
    spec
      ? row.title + " switches to " + spec + " at its next turn"
      : row.title + " goes back to the model new sessions run on, from its next turn",
    false,
  );
  // AND THE ROW IS REDRAWN FROM THE SERVER, so the choice it carries is the one that was stored rather than
  // the one this page hoped for.
  refreshPanel(panelCurrentSeen);
}
/**
 * A PRESS AIMED PAST THE SHEET. Returns the id of the row whose trigger the press point is on, or null when
 * the press is the sheet's own business.
 *
 * **Why this exists.** The sheet is a popover OVER the rows below: it is absolutely positioned and hangs from its
 * own trigger, and it has to, there is nowhere else for it to go -- so a trigger in the NEXT row is UNDER
 * it, and a press aimed at that trigger lands on a sheet item instead. Measured in Chrome, 2026-10-01: that
 * is how a session was deleted from a press aimed at the next row's dots. The confirmation stood in front
 * of it, so nothing was lost, but the press did something nobody asked for.
 *
 * **What is decided, and on what.** Geometry, because nothing else can tell the two apart: a press point
 * inside ANOTHER row's trigger box is that trigger's press, whatever is painted over it. The trigger's own
 * box is the honest measure of what a person aimed at -- it IS the control, its box is what the browser hit
 * tests -- and a point outside it is a point on the sheet. A press with NO point -- Enter or Space on an
 * item -- is unambiguous and never yields.
 *
 * **What the sheet does about it.** It yields: the item does nothing, and the menu MOVES to the row that was
 * aimed at, which is exactly what pressing a trigger does (panelMenuFor is a single id, and a switch is what
 * one id means). So a press that meant "the next row" gets the next row, in one press, and no control is
 * ever fired by a press aimed past it.
 *
 * **THE STYLESHEET ROUTE IS THE NICER ONE**, and this is the half that needs no sheet rule changed: keeping
 * the sheet out of the trigger column (hung from the LEFT edge of its trigger, or clipped so that its corner
 * never reaches one) removes the ambiguity rather than resolving it at press time. Note that the answer is
 * NOT to paint the row's trigger above the sheet: web_test.ts pins the absence of a stacking order on this
 * page, and the note in shared/web_panel_css.ts records that the row on top was tried and photographed looking
 * wrong. Until the sheet moves, this decides it as the press arrives, against boxes measured at that moment
 * rather than cached.
 */
function panelTriggerAimedAt(e) {
  if (panelMenuFor === null) return null;
  // A KEYBOARD PRESS HAS NO POINT, so it is not aimed at anything covered and must not be swallowed.
  // Certified twice, because the two halves are separate facts: a press with no coordinates at all (a rig,
  // a synthetic press) has nothing to compare, and a press with no CLICK DETAIL is a keyboard activation --
  // Enter or Space on the item -- whatever point the browser hands it.
  if (!e || typeof e.clientX !== "number" || typeof e.clientY !== "number") return null;
  if (e.detail === 0) return null;
  var list = document.getElementById("wslist");
  var rows = (list && list.children) || [];
  for (var i = 0; i < rows.length; i++) {
    var kids = rows[i].children || [];
    for (var j = 0; j < kids.length; j++) {
      if (("" + (kids[j].className || "")).split(" ").indexOf("blockacts") < 0) continue;
      // THE TRIGGERS ARE SEARCHED UNDER THE STRIP, NOT READ AS ITS CHILDREN (2026-12-01): the panel hands a row
      // one wrapper holding the fill and the trigger, so the trigger is a level deeper than it used to be.
      var strip = [];
      (function collect(node) {
        var cs = node.children || [];
        for (var m = 0; m < cs.length; m++) {
          strip.push(cs[m]);
          collect(cs[m]);
        }
      })(kids[j]);
      for (var k = 0; k < strip.length; k++) {
        var b = strip[k];
        if (("" + (b.className || "")).split(" ").indexOf("dots") < 0) continue;
        var key = "" + (b.getAttribute ? b.getAttribute("data-focus") : "");
        // ITS OWN TRIGGER IS NOT PAST THE SHEET: the open row's dots sits above the sheet, never under it.
        if (key === panelMenuFor + " dots") continue;
        if (!b.getBoundingClientRect) continue; // no layout at all (a rig): nothing to compare against
        var r = b.getBoundingClientRect();
        if (!r || !r.width || !r.height) continue;
        if (
          e.clientX >= r.left && e.clientX < r.right && e.clientY >= r.top && e.clientY < r.bottom
        ) {
          var id = key.slice(0, key.length - " dots".length);
          return id || null;
        }
      }
    }
  }
  return null;
}
/**
 * ONE LINE AT THE TOP OF EVERY SHEET ITEM'S HANDLER: true when the press was aimed past the sheet, in which
 * case the menu has already moved to the row that was aimed at and this item does nothing.
 */
function sheetYields(e) {
  var aimed = panelTriggerAimedAt(e);
  if (aimed === null) return false;
  panelMenuFor = aimed;
  drawPanel(panelRowsSeen, panelCurrentSeen);
  return true;
}
/** One control in the strip. A real button with a title, because these three verbs are easy to confuse. */
/**
 * THE OPEN MENU for one row: the same three verbs, stacked, built fresh on every draw.
 *
 * Not hidden-and-shown, because drawPanel empties #wslist and rebuilds every row on each redraw --
 * so the open state has to be an ID held out here (panelMenuFor), or a menu would close itself under your
 * cursor while you read it. Same reason panelStopping is an ID and not a class on a button.
 */
/**
 * THE PANEL'S LIST OF VERBS FOR ONE ROW. The MENU is `client/sheet.js` `sheet()`; what a row OFFERS is this
 * page's decision, and it is the only thing that has to live here.
 *
 * The order is the panel's, and each position is argued in the comments below: interrupt (the turn in flight),
 * stop agent (the process), model (what the NEXT start is built with), rename (the label), delete (the session).
 */
function panelSheet(w) {
  var items = [];
  // INTERRUPT, first, and only on the row of the session this page is SHOWING (Xiaohu, 2026-09-29): an
  // interrupt travels on the conversation socket and nowhere else, and this page holds exactly one socket.
  var lead = panelTurn && w.id === panelCurrentSeen ? turnStopButton() : null;
  if (w.open) {
    items.push({
      label: panelStopping === w.id ? "stopping…" : "stop agent",
      verb: "stop",
      focus: w.id + " stop",
      disabled: panelStopping === w.id,
      keepMenu: true,
      title:
        "Ends the agent process and frees what it holds. The conversation is KEPT — opening this session " +
        "again starts a new agent on the same history. Not the same as Interrupt above, which ends the " +
        "turn in flight and leaves the agent running.",
    });
  }
  items.push({
    label: "model",
    verb: "model",
    focus: w.id + " model",
    title:
      "Choose the model this session runs on WHEN IT NEXT STARTS, from the models configured on the " +
      "settings page. Nothing running changes now: an open agent keeps the provider it was built with.",
  });
  items.push({
    label: "rename",
    verb: "rename",
    focus: w.id + " rename",
    title:
      "Change the name this row shows, in a dialog over the page. It is a LABEL and nothing else: two " +
      "sessions may share one, and the row is still reached by its id.",
  });
  items.push({
    label: "delete",
    verb: "delete",
    focus: w.id + " delete",
    danger: true,
    title: deleteWarning(w),
  });
  return sheetOf({
    lead: lead,
    yields: sheetYields,
    items: items,
    onPress: function (item) {
      if (!item.keepMenu) panelMenuFor = null;
      runPanelVerb(item.verb, w);
    },
  });
} /**
 * THE TURN-STOP ITEM. A real button: Tab reaches it, Enter and Space press it. Its mousedown is cancelled,
 * as the top row's controls do (keepFocus, below), so a mouse press leaves the caret -- and so the
 * draft -- in the composer. The press closes the menu and hands the rest to panelTurn.stop, which sends on
 * an OPEN socket or not at all (sendNow; never queued, see ca60ab7).
 */

function turnStopButton() {
  // **THE PRODUCT'S PRESS** (2026-12-03): `.act` was this file's own name for a button, and the only rule that
  // reached it was `.blockacts > .act`, which this control is not inside.
  var b = Button({ children: "Interrupt" });
  b.title =
    "Interrupts the turn the agent is running now. The agent and the conversation stay; only this " +
    "turn ends. Offered while a turn is running.";
  b.disabled = !panelTurn.busy();
  b.setAttribute("data-focus", panelCurrentSeen + " turn");
  b.onmousedown = function (e) {
    e.preventDefault();
  };
  b.onclick = function (e) {
    if (sheetYields(e)) return;
    panelMenuFor = null;
    drawPanel(panelRowsSeen, panelCurrentSeen);
    panelTurn.stop();
  };
  return b;
}
/**
 * STOP LOOM -- the program, not this session -- and DEV ONLY: every region between two such markers is
 * cut out of the page a server without the route serves (stripDevOnly, in page_boot.ts), so a release
 * has neither the control nor these words.
 *
 * LABELLED WHAT IT DOES (2026-11-06, card t20261106-071225-ebf0): it read `Terminate loombot`, which names the
 * program to a customer in a word none of them use, so it is `Stop loom` now. What it does is what it always
 * did -- it is a CLOSE and not a restart: nothing inside restarts anything, and what
 * brings it back is outside it -- a shell loop, launchd, systemd (loom-hq/docs/runner.md carries the one-liner).
 * The card names what dies and where the conversation comes back, because pressing this loses every session
 * it serves, every job it started and the turn in flight.
 *
 * **IT WEARS THE PAGE'S OWN DESTRUCTIVE CLASS** (2026-11-28): `act danger` was the DRAWER's button
 * primitive wearing a colour, so the per-role gate -- which finds a role by CLASS -- measured every
 * destructive verb on this page except this one. `.blockdel` is a block action that deletes, the same family
 * as .modeldel / .piirowdel / .devrowdel, and `shared/web_panel_css.ts` draws all four with one rule: text,
 * the meta size, the theme's danger ink, no box.
 *
 * NO RECORD AND NO NOTICE, both by decision: this is a developer feature, "did my change take effect" is
 * answered by the change, and nothing is written down about the close.
 */
function closeDaemonItem() {
  // **THE PRODUCT'S DANGER PRESS** (2026-12-03): `.blockdel` was a third name for the same control.
  var b = Button({ kind: "danger", children: "Stop loom" });
  b.title =
    "Stops loom on this machine, and everything it is running: every session it serves, every job it " +
    "started, and the turn in flight. Conversations are kept, and this address is where you come back to " +
    "once loom is running again -- which nothing here does.";
  b.setAttribute("data-focus", "loombot close");
  b.onmousedown = function (e) {
    e.preventDefault();
  };
  b.onclick = function (e) {
    if (sheetYields(e)) return;
    closeDaemonAsk();
  };
  return b;
}
/**
 * THE QUESTION, ASKED IN THE PAGE'S ONE CARD (2026-11-28).
 *
 * IT WAS `window.confirm()`, WHICH IS A SHAPE THIS PRODUCT DOES NOT OWN: an OS dialog, in the browser's own
 * type, over a page whose every other destructive press -- delete a session, delete a value, revoke a
 * device, revoke every device -- asks in the one card (`dialogConfirm`). The card is also the only one of
 * the two that keeps the question on screen while the answer is written up: `dialogConfirm`'s contract is
 * that nothing closes it but its action's own success, so a refusal stays up with the server's sentence in
 * it, where a system dialog's `alert` would need a second shape to say the same thing.
 *
 * AND IT STILL CANNOT WAIT FOR AN ANSWER: the server answers 200 and then exits, so this page is about to
 * die with it. A 401 or any other refusal is the one thing still sayable; a DROPPED CONNECTION is the close
 * itself, and is treated as one rather than as a failure.
 */
function closeDaemonAsk() {
  dialogConfirm({
    title: "stop loom",
    loss: closeWarning(),
    label: "stop",
    act: function () {
      panelMenuFor = null;
      return fetch("/apis/close", { method: "POST" }).then(function (res) {
        if (res.ok || res.status === 401) {
          dialogClose();
          return;
        }
        dialogLoss("loombot refused the close (" + res.status + ").");
      }, function () {
        // NO ANSWER AT ALL, which is what a close looks like from here: the process went down under the
        // request. A browser may report the dropped connection instead of the 200 -- both are the close.
        dialogClose();
      });
    },
  });
}
/**
 * WHAT PRESSING IT LOSES, in the one sentence a confirm carries -- and where you come back.
 *
 * IT NAMES THE THREE KINDS OF THING THAT DIE, and WHERE YOU COME BACK: a button that kills the server
 * which served it is otherwise a mystery, and the answer -- this same address, once loom is running again --
 * is not derivable from the control. STARTING IT AGAIN IS NOT THIS PAGE'S JOB (loom-hq/docs/runner.md).
 * IT IS A CARD'S LINE NOW (2026-11-28), so the title asks the question and this answers it: the "Stop loom?"
 * and the blank lines went with the system dialog that needed them, and the four facts stay (the sessions,
 * the jobs, the turn in flight, and the address).
 */
function closeWarning() {
  return "Everything it is running stops with it: every session it serves, every job it started and the " +
    "turn in flight. Conversations are kept on disk, so nothing said is lost. This page goes too - open " +
    "this same address again once loom is running again, because stopping it does not start it.";
}
/**
 * **THE MACHINE'S OWN BOX, FILLED ONCE AT LOAD**: the control belongs to the DAEMON,
 * so it is drawn into a section of its own on /settings, under the one that configures a model - and NOT
 * into the model form, where it used to sit at the bottom, under 'add model'.
 * IT IS NOT IN THE SESSION LIST, and it is not on any other page: this is a machine-level action, and the
 * only page that holds machine-level things is /settings.
 *
 * THE ONE LINE ABOVE IT SAYS WHAT IT DOES, which is the other half of moving it: a destructive control
 * outside the form it is not about has to explain itself. Both the line and the button are cut from a
 * release's bytes with the rest of this region, so a release shows an empty, invisible pair.
 */
function daemonBind() {
  var box = document.getElementById("provdaemon");
  if (!box) return;
  box.textContent = "";
  // THE PARAGRAPH ABOVE THE PRESS IS GONE (2026-11-06, card t20261106-071225-ebf0): it said "This page is
  // served by loombot. Stopping it ends every session it is serving...", which is a sentence about the plumbing
  // on a page whose subject is the machine, and it named the daemon twice. What it was explaining is said
  // where the decision is taken - `closeWarning`, at the press - and the press is now called what it does.
  // `#provdaemonnote` stays in both documents' markup (the served-bytes census counts it) and stays hidden.
  box.appendChild(closeDaemonItem());
}
/**
 * ONE ROW — the panel's, and the picker's too (third argument, card t20261123-213253-de24).
 *
 * **THE PICKER'S WELCOME DRAWS THIS SAME ROW** rather than a second visual language for the same facts: the
 * dot, the name, the status word and a second line, out of the same classes (`.block`, `.ws`, `.name`,
 * `.st`, `.about`), so there is one thing to learn and one thing to change. What the third argument
 * changes is what the two surfaces are FOR:
 *
 *   • THE NAME LINE falls back to the last thing said when the row has no name. The panel's row never
 *     needed that (a nameless session still reads `(unnamed)` there, beside a list you know), but on the
 *     picker an empty first line with a caption under it looks like a bug rather than like a session
 *     nobody has named — the owner's words — so the last thing said takes the line.
 *   • THE SECOND LINE is 'the last thing said · how long ago' rather than '12 turns · 2h ago · began 09:15'.
 *     Turns are the sidebar's business: what a person choosing a session wants to know is what it was
 *     last doing and when.
 *   • THERE ARE NO ROW ACTIONS. Stop, rename and delete live in the panel, where a list is being managed;
 *     the picker is a list being CHOSEN from, and the row is one link to one session.
 */
/**
 * THE PANEL'S HALF OF A ROW: what the dots mean, which menu is open, and what a press does. The DRAWING is
 * `client/block.js` `row()` - the same function a page that is not the panel calls - and this FILLS ITS SLOTS:
 * the state column, the content line and the action line (the fill, the trigger and the open sheet).
 *
 * THE SPLIT IS THE WHOLE POINT (owner, 2026-11-29): `panelMenuFor`, `panelTurn`, `panelWord` and `panelStatus`
 * are the panel's, and a row that read them could not be drawn anywhere else. Everything below is either a fact
 * off `w` or a decision this page owns.
 */
var WELCOME_MAX = 5;
var WELCOME_MIN = 3;
var WELCOME_OFFER = "Type what you want done, or continue a session below.";
var WELCOME_ALONE = "Type what you want done to start a session.";
// **THE GREETING'S OWN WORDS, WHICH THE DOCUMENT NO LONGER CARRIES** (card t20261207-002211-b709, 2026-12-06):
// the heading and the sentence about where everything else is used to be written into `shared/web_page_html.ts`,
// and no component knew them. They are drawn by `drawWelcome` now, together with the two state sentences above,
// because the document is ONE file served to every page and may carry only what never changes.
//
// "ALL" IS LOAD-BEARING (the owner, 2026-11-24): the rows below are a shortcut of at most five, the sidebar's
// list is the complete one, and the word is what says those are not the same set. It names a place and a thing
// the page draws, and the mark is at the TOP LEFT (measured: #menu sits at x 12..52 on a 390px screen) - so the
// sentence names the corner that is true. The heading is the product's, and it is the same in both states.
var WELCOME_HEADING = "welcome to loom";
var WELCOME_WHERE = "Click the logo at the top left for settings and all sessions.";

/** THE PICKER SECOND LINE: what it was last doing and when, and nothing about turns. */
function welcomeAbout(w) {
  var parts = [];
  if (w.title && w.last) parts.push(w.last);
  if (w.at) parts.push(since(w.at));
  return parts.join(" · ");
}

function panelRow(w, here, pick) {
  var href = platform.sessionAddress(w.id);
  var word = panelWord(w);
  var status = panelStatus(w);
  // **THE FOUR SLOTS ARE FILLED HERE, AND THE DRAWING DECIDES NONE OF THEM** (owner, 2026-12-01: 最左边一个optional的状态列，
  // 里面放绿点或者check之类。由caller决定。然后是右边的标题行内容行和optional的动作行). The status column is the dot; the
  // action line is the panel's own strip - the fill that makes the empty side of the row a link, the menu trigger,
  // and the open sheet - which used to be drawn INSIDE `row()`, where every other page had to delete it.
  var dot = document.createElement("span");
  dot.className = "dot " + (word || status.dot);
  var acts = document.createElement("div");
  acts.className = "panelacts";
  var fill = document.createElement("a");
  fill.className = "fill";
  fill.href = href;
  fill.setAttribute("tabindex", "-1");
  fill.setAttribute("aria-hidden", "true");
  keepFocus(fill);
  // A FOCUS THAT LANDS ON THE DUPLICATE GOES TO THE ROW REAL LINK (the duplicate is aria-hidden, and a focused
  // node inside one is what Chrome refuses). The row is the wrapper's parent, so the link is found from there.
  fill.onfocus = function () {
    var rowEl = acts.parentNode;
    var link = rowEl && rowEl.querySelector ? rowEl.querySelector(".blockmain") : null;
    if (link && link.focus) link.focus();
  };
  acts.appendChild(fill);
  var dots = document.createElement("button");
  dots.type = "button";
  dots.className = "act dots";
  dots.setAttribute("data-focus", w.id + " dots");
  dots.textContent = "\u22ef";
  dots.title = "stop or delete " + w.title;
  dots.setAttribute("aria-haspopup", "menu");
  dots.setAttribute("aria-expanded", panelMenuFor === w.id ? "true" : "false");
  dots.onclick = function () {
    // A TOGGLE, so the same press closes it, and ONE open menu at a time because the state is a single id -
    // so setting it before asking which menus to shut makes shutMenu see THIS one and stop.
    var opening = panelMenuFor !== w.id;
    shutMenu();
    panelMenuFor = opening ? w.id : null;
    drawPanel(panelRowsSeen, panelCurrentSeen);
  };
  acts.appendChild(dots);
  // THE OPEN ROW IS THE CONTAINING BLOCK FOR ITS SHEET, and the class is the stylesheet one (shared/row_css.ts):
  // a positioned strip on EVERY row puts the next row trigger on top of this row open menu.
  acts.className = panelMenuFor === w.id ? "panelacts menuopen" : "panelacts";
  if (panelMenuFor === w.id) acts.appendChild(panelSheet(w));
  // THE PANEL ROW IS A BLOCK (owner, 2026-12-04: the row pattern is the product block). Its left-hand mark
  // is the dot, its right-hand word is the state, its body is the facts line and its action line is the
  // panel strip - the fill, the trigger and the open sheet.
  return Block({
    // A ROW WITH NO NAME PUTS THE LAST THING SAID ON ITS FIRST LINE, and only the picker does that: the
    // sidebar always has a name to draw, and a nameless session is the one the welcome list offers.
    // **THE PICKER'S LIST IS THE ONE ROW AT 16** (owner, 2026-12-08: 除了new session页的列表). Every other panel
    // row is the label size; this one is what a person reads when the page is otherwise empty, so it keeps the
    // body size and says so through the component rather than through a rule of its own.
    title: Title({
      size: pick ? "welcome" : "row",
      children: pick ? (w.title || w.last || "") : w.title,
    }),
    titleL: pick ? null : dot,
    right: word || status.word || null,
    body: pick
      ? welcomeAbout(w)
      : (w.turns ? (w.turns === 1 ? "1 turn \u00b7 " : w.turns + " turns \u00b7 ") : "") +
        since(w.at) + " \u00b7 began " + began(w.created),
    acts: pick ? null : acts,
    href: href,
    last: w.last || null,
    current: here,
    className: w.id === panelMenuFor ? "menuopen" : "",
  });
}
/**
 * **THE GREETING'S WORDS, AND THE ONE PLACE THEY ARE SAID** (card t20261207-002211-b709, 2026-12-06).
 *
 * WHAT THIS REPLACES: `shared/web_page_html.ts` wrote the mark, the h1 and the sentence about where settings
 * are into the document, and no component knew them - so the product's first screen was worded in a string
 * that lived in a skeleton. The document is ONE file served to every page (`tools/client_build.ts`: `/`,
 * `/client/` and `/session/<id>` are one document), and a document may carry only what NEVER changes: a
 * container, an id, a label. A heading is copy, and copy is the script's.
 *
 * THE ELEMENTS STAY IN THE DOCUMENT (`#welcome h1 .mark`, `#welcomewhere`, `#welcomewhat`), because a
 * stylesheet names them (`shared/panel.css`) and `rename-probe/probe.ts` measures the h1. Only the words move.
 *
 * THE MARK IS PUT IN AS A DRAWING, AND THIS IS THE ONE `innerHTML` IN THIS FILE - deliberately, and nowhere
 * else may one be added. Everywhere else the rule stands: nothing here assembles markup out of a string, because
 * the strings that reach a page include model-authored ones (`web_test.ts` holds that line, and the account
 * row's writer reads the served row back rather than pasting it). `navMark()` is not one of those strings: it is
 * a constant in `shared/brand_icon.ts`, the owner's drawing with nothing interpolated, and the alternative is
 * what b709 shipped - `textContent`, which puts the SVG's SOURCE in the span as text and draws no mark at all.
 * A browser does not parse markup out of `textContent`; it does out of `innerHTML`, which is the point.
 *
 * THE BUNDLE CHECK IS NOT WHAT THIS CIRCUMVENTS: `tools/page_build.ts` `clientBundle` refuses an HTML comment
 * opener or a script terminator in the bytes of a script, and it is right to - either one puts the parser into
 * a state the page never asked for. That is a fact about SOURCE, checked before the script reaches a `<script>`
 * element. What `innerHTML` hands the parser is a RUNTIME string, and the drawing carries neither sequence
 * (asserted by `tests/brand_icon_test.ts`), so nothing here can close the element it is written from.
 *
 * THE WORDS ARE PUT IN ONCE: an h1 that already says something is a page that has drawn this already, and
 * a redraw must not stack a second heading into it.
 */
function drawWelcomeWords() {
  // FOUND FROM THE PARAGRAPHS AND NOT FROM THE DOCUMENT, and that is not a shortcut: `document.querySelector`
  // is an API the panel's rigs do not have, and a page that fails to LOAD because of a missing method would
  // take every other thing this file draws down with it. The h1 is the one element the two sentences sit
  // under, so `parentNode` is the whole of the walk.
  var where = document.getElementById("welcomewhere");
  var h1 = where && where.parentNode ? where.parentNode.querySelector("h1") : null;
  if (h1 && !h1.textContent) {
    var mark = h1.querySelector(".mark");
    // THE ONE `innerHTML` IN THIS FILE - see the note above this function for why it is safe here and why
    // nothing else may do it.
    if (mark) mark.innerHTML = navMark();
    h1.appendChild(document.createTextNode(WELCOME_HEADING));
  }
  if (where && !where.textContent) where.textContent = WELCOME_WHERE;
}
/**
 * **THE PICKER OFFERS THE SESSIONS YOU WERE LAST IN, UNDER ONE HEADING** (card t20261123-213253-de24, and
 * the owner's shape of 2026-11-24): every OPEN session first, then closed ones only to make the list up to
 * three, capped at five — see WELCOME_MAX/WELCOME_MIN. One heading, "Recent sessions", in both states: two
 * headings that described states was the thing he asked to remove, and the rows say their own state already
 * (`idle`, `closed`), so there is no divider between the two halves either.
 *
 * THE ROW THAT IS UP IS THE ROW THE SIDEBAR PUTS ABOVE ITS DIVIDER (`running`), which is the same fact in
 * both places and the reason there is no second notion of "open" here: a session whose root has ended is
 * `open` and dead (`loombot/registry.ts`), and it belongs with the ones you come back to, not with the ones
 * that are answering now. And there is no 'continue' row singled out: any of these can be continued, so
 * picking one out would be inventing a third case.
 *
 * THE ORDER IS THE SERVER'S. `list()` sorts each group by last use (`lastUsed`) and sends the rows in that
 * order, so this does not sort and cannot disagree with the sidebar about which of two sessions was used
 * last — the two surfaces draw one ordering.
 *
 * NOTHING IS FETCHED AND NOTHING IS ON A TIMER: these are the rows the page was served (`PANEL_BOOT`) and
 * every later read and frame, which `panelShow` already receives. The page draws; it does not ask.
 *
 * THE KEY IS SO A REDRAW THAT WOULD DRAW THE SAME THING DRAWS NOTHING: `panelShow` runs on every frame, and
 * rebuilding four links for a frame that changed a row nobody here shows is the churn `panelReconcile`
 * exists to avoid.
 */
var welcomeDrawn = "";
function drawWelcome(rows) {
  // THE PICKER AND NOWHERE ELSE. `HERE` is the path read once (`pagePath`/`sessionInPath`), the same rule
  // `client/conversation.js` uses to un-hide the element — and on a session page the block is hidden, so
  // drawing it would spend nodes on something nobody can see.
  var box = document.getElementById("welcomelist");
  if (!box || HERE !== "new") return;
  // **THE GREETING'S WORDS ARE DRAWN HERE TOO, AND ONCE** (card t20261207-002211-b709): the document ships the
  // heading and the two paragraphs EMPTY, so a page whose script never ran says nothing rather than "loading…".
  // This runs before the key check below on purpose - the words are the same in every state, and a redraw that
  // changes no row must still be able to fill them (a first paint with no `PANEL_BOOT` reaches here with rows
  // that draw nothing new). Writing the same text twice is a no-op the DOM already collapses.
  drawWelcomeWords();
  // **EVERY OPEN SESSION, THEN CLOSED ONES ONLY TO MAKE UP THE FLOOR, THEN THE CEILING** (the owner,
  // 2026-11-24): the server's order is last use, so both halves arrive most-recently-used first and this
  // neither sorts nor merges — it slices. A machine with six sessions up shows the five most recently used
  // and lets "all sessions are at the top left" carry the rest.
  var up = [];
  var closed = [];
  var i;
  for (i = 0; i < rows.length; i++) (rows[i].running ? up : closed).push(rows[i]);
  var picked;
  if (up.length >= WELCOME_MAX) picked = up.slice(0, WELCOME_MAX);
  else if (up.length >= WELCOME_MIN) picked = up;
  else picked = up.concat(closed.slice(0, WELCOME_MIN - up.length));
  // **ONE HEADING FOR BOTH STATES** (the owner, 2026-11-24): two headings — one per state — was the thing to
  // remove. The rows say their own state (idle / closed), so there is no divider between the two halves
  // either: a line would be a second way to say what every row already says.
  var head = "Recent sessions";
  var key = head;
  for (i = 0; i < picked.length; i++) {
    var w = picked[i];
    key += "|" + w.id + "~" + w.title + "~" + w.last + "~" + w.at + "~" + w.state;
  }
  if (key === welcomeDrawn) return;
  welcomeDrawn = key;
  // WHAT TO DO, by state (see WELCOME_OFFER/WELCOME_ALONE). Drawn HERE rather than in the markup because it
  // is a fact about the rows, and this is the one place that knows them. The sentence above it, about where
  // settings are, is drawn by `drawWelcomeWords` - it is copy, not a fact about the rows.
  var what = document.getElementById("welcomewhat");
  if (what) what.textContent = picked.length ? WELCOME_OFFER : WELCOME_ALONE;
  // **THE LIST IS A CARD OF ITS OWN, AND IT IS NOT THERE WHEN THERE IS NOTHING IN IT** (the owner,
  // 2026-11-24): the greeting is one card and the rows are another, so the list reads as its own thing rather
  // than as a footnote. With no sessions there is no second card at all — not an empty box with a heading
  // over nothing — and the shipping markup already has it hidden, which is also what a script-less page
  // keeps.
  var card = document.getElementById("welcomerecent");
  if (card) card.hidden = picked.length === 0;
  while (box.children.length) box.removeChild(box.children[0]);
  // A MACHINE NOBODY HAS USED YET SAYS NOTHING HERE: the greeting is the page, and a heading over no rows
  // would be a section that exists to be empty.
  if (!picked.length) return;
  var label = document.createElement("div");
  label.className = "whead";
  label.textContent = head;
  box.appendChild(label);
  for (i = 0; i < picked.length; i++) box.appendChild(panelRow(picked[i], false, true));
}
/**
 * **WHERE THE ROW'S MENU HANGS — BELOW THE BUTTON WHEN THERE IS ROOM, ABOVE IT WHEN THERE IS NOT** (the owner's
 * phone, 2026-11-24: the `⋯` menu of the LAST row was drawn across the drawer's `new session…` button, and on a
 * longer list its own bottom ran off the drawer entirely).
 *
 * MEASURED BEFORE THIS: six sessions, 390x844 — the last row's sheet at y 765..904, the drawer ending at 844,
 * so `rename` and `delete` were below the fold and `elementFromPoint` at their centres answered NOTHING; with
 * three sessions the sheet was at y 486..624 and the footer at 507..546, so the menu covered the middle of a
 * button that belongs to the drawer.
 *
 * NOT A Z-INDEX, and that is the file's own rule (PANEL_CSS: "hold only while nothing here has a z-index.
 * tests/web_test.ts keeps it that way" — and the one time a z-index was added in this panel it put a card over
 * the drawer). The menu is a positioned box inside a positioned strip: the only problem is WHERE it hangs, so
 * where it hangs is what moves. The paint order was already right — `elementFromPoint` at every item's centre
 * answered that item before this change — so a person never pressed delete and got a new session; what was
 * wrong is that it LOOKED sliced in half and that the bottom of a long list's menu could not be reached.
 *
 * READ, DECIDE, WRITE (and never per frame — only while a menu is open): if its bottom would pass the panel's
 * bottom it flips up; if flipping up would pass the panel's TOP it stays down, because a menu clipped at the
 * top of the drawer is no better than one clipped at the bottom.
 */
function panelPlaceSheet() {
  var found = document.querySelectorAll ? document.querySelectorAll("#wslist .sheet") : [];
  var sheet = found && found[0];
  // THE MENU IS PART OF THE STRIP IT CAME FROM (2026-12-05): `client/menu.js` keeps a menu open
  // while the press is inside an element carrying `data-menu-keep`, and this is that element.
  if (sheet) sheet.setAttribute("data-menu-keep", "");
  if (!sheet || !sheet.getBoundingClientRect) return;
  sheet.classList.remove("up");
  var panel = document.getElementById("panel");
  if (!panel || !panel.getBoundingClientRect) return;
  var box = panel.getBoundingClientRect();
  var rect = sheet.getBoundingClientRect();
  if (rect.bottom <= box.bottom - 4) return;
  sheet.classList.add("up");
  var flipped = sheet.getBoundingClientRect();
  if (flipped.top < box.top + 4) sheet.classList.remove("up");
}
// The last draw, so the list control can be relabelled without refetching. Two variables rather than the
// DOM back, because the label is built from the ROWS and the DOM has only what was rendered.
export var panelRowsSeen = [];
export var panelCurrentSeen = null;
// WHICH ROW'S MENU IS OPEN, and WHICH ROW IS STOPPING, as session ids rather than DOM state -- drawPanel
// empties #wslist and rebuilds every row on each redraw, so a class on a button would be wiped
// mid-interaction and an open menu would shut itself while you were reading it.
export var panelMenuFor = null;
var panelStopping = null;
/**
 * WHICH ROW IS BEING OPENED, as a session id, or null (card t20261024-035214-0959).
 *
 * A ROW THAT IS BEING STARTED SAYS SO rather than saying `closed`. The word comes off the SERVER's row
 * (`status` is `closed` for a session with no agent, and `running` is the server's fact about the
 * divider), so between the press and the first row that says the session is up, the row the reader is
 * looking at is the CURRENT one, marked as here, and labelled `closed` — which is what Xiaohu saw and
 * read as a broken page. What is added is ONE WORD for as long as this holds it; the grouping below the
 * divider is not touched, because where the divider goes is the server's answer and not this page's.
 *
 * AN ID RATHER THAN A CLASS on the row, for the reason panelStopping is: drawPanel rebuilds rows, and a
 * flag living in the DOM would be wiped by the next redraw.
 */
var panelOpening = null;
// WHICH ROW IS BEING RENAMED, and what has been typed into it so far. An id like the two above, and for one
// more reason: SAVE reads panelRenameText rather than the field, so what you typed is not the DOM's to keep.
// While it is set the dialog is open (openRenameModal) and the redraw is PAUSED (refreshPanel).
var panelRenaming = null;
var panelRenameText = "";
// THE TURN ON SCREEN: { busy(), stop() }, set by the conversation page for its own session and null on the
// home page. How the panel offers 'Interrupt' without holding a socket of its own.
var panelTurn = null;
/**
 * THE SOCKET'S SIDE OF THE MENU, SET BY THE CONVERSATION PAGE: how the panel asks whether a turn is
 * running and how it asks for one to stop (`turnStopButton`). The home page and /settings leave it null,
 * and the sheet is drawn without the control (`drawPanel`), which is the whole of the difference.
 *
 * A SETTER RATHER THAN AN EXPORTED `panelTurn`: the page ASSIGNS it (`setPanelTurn({busy, stop})`, which
 * was `panelTurn = {...}`), and an imported binding cannot be assigned to.
 */
export function setPanelTurn(t) {
  panelTurn = t;
}
// THE PAGE'S OWN SESSION SWITCH, LENT BACK THE SAME WAY (card t20261024-110104-aa28). `switchTo` lives in
// the conversation module, and panel.js cannot import it - the import runs the other way - but the sheet's
// close on a settings PLACE has to make the exact move pressing a row makes: address, socket and log, in
// this document, with no load. The conversation page lends it at load (`setSessionGo(switchTo)`), beside
// the turn it already lends here; a page that has not registered one (a page with no conversation module
// behind it) leaves it null, and the close falls back to the app's own address. A SETTER rather than an
// exported binding, for the same reason `setPanelTurn` is one.
var sessionGo = null;
export function setSessionGo(fn) {
  sessionGo = fn;
}
/* ════════════════════════════════════════════════════════════════════════════
   THE TAP ON A NOTIFICATION (cards t20261028-040757-2093 and t20261028-041748-2963): the service worker posts
   `{loom:'open-session', session}` into a page it already controls, and this is that page's half - the last step
   of "a tap lands on THAT session".

   WHY A MESSAGE AND NOT AN ADDRESS. A notification's own `openWindow` makes a NEW TAB, and a new tab holds no
   lease: it has no ticket on its address and none in its sessionStorage, so it answers 'no lease in this tab and no
   ticket on its address' (measured 2026-10-27, card t20261025-042734-8733). The tab that is ALREADY OPEN is the
   one holding the lease, and a message is the only way into it.

   TWO WAYS IN, because there are two kinds of page here. A SESSION page has the conversation module loaded and
   `sessionGo` lent to it, so the tap is the same in-document move a press on a row makes - address, socket and
   log, no load. The PICKER (`/`) has no conversation module behind it, so there is no switch to ask for and the
   address is what opens the session; it is a real load, in the tab that holds the lease, at the address
   `platform.sessionAddress` spells for whichever home this is.
   ════════════════════════════════════════════════════════════════════════════ */
function takeOpenSession(event) {
  var data = event && event.data;
  if (!data || data.loom !== "open-session") return;
  var id = typeof data.session === "string" ? data.session : "";
  if (id === "") return;
  if (sessionGo) {
    sessionGo(id);
    return;
  }
  var address = platform.sessionAddress(id);
  if (address === "") return;
  location.assign(address);
}
// A BROWSER WITH NO SERVICE WORKER NEVER POSTS ONE, and a page of this origin that is not controlled is not
// reached by the worker at all - so the listener is registered only where there is something to listen to.
if (typeof navigator !== "undefined" && navigator.serviceWorker) {
  navigator.serviceWorker.addEventListener("message", takeOpenSession);
}
// THE ROW MENU: open exactly while a row's id is held, and closing it is a redraw (the state is the id).
menuLayer("session", function () {
  return panelMenuFor !== null;
}, function () {
  panelMenuFor = null;
  drawPanel(panelRowsSeen, panelCurrentSeen);
});
/**
 * CLICK ANYWHERE ELSE AND THE MENU SHUTS. Xiaohu asked for this: a popover you can only dismiss by finding
 * its own trigger again is one you have to remember how to close.
 *
 * At the DOCUMENT, so there is no overlay element and nothing to unbind. The trigger's own handler runs
 * first, in the target phase, and this runs as the same click bubbles up -- so a click that STARTED inside
 * an action strip is left alone, which is what keeps the trigger a toggle, keeps clicking another row's
 * trigger a switch rather than a close, and keeps the menu open on stop agent, where it deliberately stays
 * to show stopping.
 *
 * The walk upwards is parentNode, not closest(): by the time this runs, the trigger handler has already
 * rebuilt the list, so the node that was clicked is detached. A removed subtree keeps its parents, so the
 * walk still answers the question correctly, while closest() on a live-tree assumption would not.
 *
 * Nothing open means nothing to do -- and returning here matters, because a redraw on every stray click
 * would fight the next redraw for no reason.
 *
 * AND IT IS ONE OF TWO CLOSERS, NOT THE ONLY ONE (card t20261021-063446-f637). A click in THIS document never
 * fires when the press lands in the APP's frame -- a separate document -- so the app page posts a dismiss
 * message instead (loombot/routes.ts appPageSnippet, client/conversation.js) and that has to reach THIS menu
 * too, which is what shutMenu() is for. The press itself stays a CLICK rather than a pointerdown on purpose:
 * a pointerdown closer would destroy the trigger the press was aimed at (drawPanel rebuilds every row), and
 * pressing another row's dots would stop being the switch it is.
 */
document.addEventListener("click", function (e) {
  if (panelMenuFor === null) return;
  for (var n = e.target; n; n = n.parentNode) {
    if (("" + (n.className || "")).split(" ").indexOf("blockacts") >= 0) return;
  }
  panelMenuFor = null;
  drawPanel(panelRowsSeen, panelCurrentSeen);
});
/**
 * THE ATTENTION BADGE on the list control (#menubadge, the conversation page's top row): a hidden list must
 * not hide a session that needs you. Absent on the home page, so this is a no-op there. Attention is what the
 * rows already paint as a warning -- the amber of a turn that failed (stalled) and the red of failed or
 * stopped -- and NOT waiting, which is a wait the agent asked for. Red wins when both are present; the
 * tooltip names every one, and the page's drawMenu folds it into the control's own label, because a
 * tooltip on an 8px dot is one only a very steady mouse would ever find.
 */
function drawPanelMark(rows) {
  var mark = document.getElementById("menubadge");
  if (!mark) return;
  var red = false;
  var said = [];
  for (var i = 0; i < rows.length; i++) {
    var w = rows[i];
    if (w.status === "failed" || w.status === "stopped") {
      red = true;
      said.push(w.title + " (" + w.status + ")");
    } else if (w.stalled) said.push(w.title + " (waits for input)");
  }
  mark.hidden = !said.length;
  mark.className = "dot" + (said.length ? (red ? " failed" : " stalled") : "");
  mark.title = said.length ? "needs attention: " + said.join(", ") : "";
  drawMenu();
}
/**
 * WHERE YOU ARE, on a phone's top row (#where, conversation page only; CSS shows it only on a phone): the
 * current SESSION's status dot -- the very class its row in the list carries -- and its title. It replaced the
 * phone banner's 'workspace · <name>' (that banner is DELETED, 2026-09-30); the status it spelled out is
 * the dot now, and in words in the title's tooltip.
 *
 * The session, not the directory: with two sessions working in one directory there is no "which workspace am
 * I in" left to answer, and what a phone needs is which of your sessions you are looking at.
 */
function drawPanelWhere(rows, currentId) {
  var name = document.getElementById("wherename");
  var dot = document.getElementById("wheredot");
  // THE LINE A PHONE ACTUALLY SEES, and the reason it carries the tooltip: the phone stylesheet hides the
  // NAME (#wherename, display:none), so the string set below would go off screen with the text it explains
  // (Xiaohu, 2026-10-02). Copied from the name's own title at the end, so the two cannot say different
  // things. Absent from the hand-rolled DOMs the panel tests build, hence the guard.
  var line = document.getElementById("where");
  if (!name || !dot) return;
  var here = null;
  for (var i = 0; i < rows.length; i++) {
    if (rows[i].id === currentId) here = rows[i];
  }
  name.textContent = here ? here.title : "";
  // THE SAME WORD THE ROW WEARS, `opening` included: on a phone this line IS the row you pressed, and a
  // second spelling of one status here is how the two come to disagree.
  var word = here ? panelWord(here) : null;
  dot.className = "dot " + (word || (here ? panelStatus(here).dot : "closed"));
  name.title = here
    ? here.title + " · " + here.where + " · " +
      (word || panelStatus(here).tip)
    : "";
  if (line) line.title = name.title;
}
/**
 * FOCUS SURVIVES A REDRAW. drawPanel rebuilds every row -- on the ⋯ toggle, on each redraw, and
 * when a turn starts or stops under an open menu -- so the button a keyboard user was on is replaced by a
 * new one and focus fell to the body: Enter on ⋯ opened the menu and the next Tab went to the first row's
 * link instead of into the menu (measured in Chrome, 2026-09-29). Each control carries data-focus, the
 * row's id and what it is, and the new control with the same key takes the focus back. Nothing is focused
 * that was not focused before, so a mouse user's caret in the composer is left alone.
 */
function panelFocusKey() {
  var a = document.activeElement;
  return a && a.getAttribute ? a.getAttribute("data-focus") : null;
}
function panelRefocus(node, key) {
  var kids = node.children || [];
  for (var i = 0; i < kids.length; i++) {
    if (kids[i].getAttribute && kids[i].getAttribute("data-focus") === key) {
      kids[i].focus();
      return true;
    }
    if (panelRefocus(kids[i], key)) return true;
  }
  return false;
}
/**
 * WHAT A ROW SAYS ABOUT ITS STATE, when the machine sent one (`registry.ts` `SessionRow`).
 *
 * A READ IS A SNAPSHOT AND A FRAME IS AN ANNOUNCEMENT, so both are accepted and `since` decides which is newer
 * there is no "a read always wins" rule, because a read that was in flight when a frame landed is the older
 * account of the same instant.
 */
function panelLearnState(row) {
  if (!row) return;
  var word = panelRowState(row);
  if (typeof word !== "string") return;
  // **THE SNAPSHOT IS AUTHORITATIVE FOR THE MOMENT IT IS SENT, AND THE FRAME IS THE INCREMENTAL PATCH** (2026-11-04, the
  // owner's decision on card t20261104-060017-0253). A full row carries its session's `state`, so a panel that has just
  // opened - or one that re-read the list after a content change - learns every session's state without needing a frame
  // it never saw. That was the hole this closes: open the page AFTER a turn failed and the old page drew `idle`, because
  // the only carrier of a state was a frame that had already gone by.
  //
  // ROWS AND FRAMES ARRIVE ON ONE SOCKET, IN ORDER, so "the later account wins" needs no clock: a row the machine sent
  // after a transition carries what the transition produced, and a row sent before it is superseded by the frame that
  // follows. What a row CANNOT do is take the INSTANT away from an account of the same state - `since` lives only in a
  // frame - so an agreeing row keeps the age the frame gave it.
  var had = panelStates[row.id];
  if (had && had.state === word && had.since > 0) return;
  panelStates[row.id] = {
    state: word,
    since: had && had.state === word ? had.since : 0,
  };
}
/**
 * WHICH ACCOUNT OF A ROW THE PANEL HOLDS — the one place the `rev` rule is decided, and the reason the
 * snapshot and the frame cannot drift apart (2026-10-22, card t20261022-t20261023-031657-add6).
 *
 * A ROW ARRIVES THROUGH ONE OF TWO DOORS: the full read (`refreshPanel` → `drawPanel`) and the socket's
 * frame (`panelApplyFrame`). Both hand every row to this function, so "which of these two is newer" is
 * answered once, in one place, for both.
 *
 * A TIMESTAMP COULD NOT ANSWER IT, and that is why the row carries a COUNTER (`loombot/registry.ts` `rev` says
 * the same from the other end): two changes inside one millisecond tie, and the case that matters is a
 * snapshot fetch in flight while a frame arrives — the page then holds two accounts of one row with nothing
 * to decide between them.
 *
 * A ROW WITH NO `rev` IS APPLIED, unconditionally: the first paint the server embeds in the document, and
 * the rows a test hands to `drawPanel`, carry none — and a row that makes no claim about its age cannot lose
 * a comparison it never entered.
 */
function applyRow(held, row) {
  for (var i = 0; i < held.length; i++) {
    if (held[i].id !== row.id) continue;
    if (row.rev !== undefined && held[i].rev !== undefined && !(row.rev > held[i].rev)) {
      // A ROW THE PANEL ALREADY HOLDS TEACHES IT NOTHING, and this line is what makes "the snapshot is
      // authoritative" safe: every redraw hands `drawPanel` the rows it is HOLDING, so learning from them would put a
      // stale `state` back over a state frame that has since moved the dot (`setTurnBusy` redraws the menu on exactly
      // that path). Only a row the machine has newly sent - a read, a frame, a fresh snapshot - is learned from.
      return held[i];
    }
    panelLearnState(row);
    return row;
  }
  panelLearnState(row);
  return row;
}
/**
 * WHERE A ROW THE PAGE HAS JUST BEEN TOLD ABOUT GOES. The server sends the rows running-first, and sorts each
 * group by a stamp it does not put IN the row (`Registry.list`), so this puts a new row at the TOP of its own
 * group — which is right for the three cases a frame carries: a session just created (newest), one that just
 * started (newest started), one that just stopped (newest stopped). A mistake here costs a row its position
 * until the next full read, never a row.
 */
function panelPlace(next, row) {
  var at = next.length;
  if (row.running) at = 0;
  else {
    for (var i = 0; i < next.length; i++) {
      if (!next[i].running) {
        at = i;
        break;
      }
    }
  }
  next.splice(at, 0, row);
}
/**
 * THE ROW NODES ON SCREEN, and the two nodes that are not rows, read off the DOM rather than remembered: a
 * full read and a frame must leave the same panel behind them, and a second record of what is on screen is
 * how the two come to disagree.
 */
function panelScreens(list) {
  var rows = {};
  var gap = null;
  var none = null;
  var kids = list.children || [];
  for (var i = 0; i < kids.length; i++) {
    var id = kids[i].getAttribute ? kids[i].getAttribute("data-id") : null;
    if (id) rows[id] = kids[i];
    else if (kids[i].className === "wsgap") gap = kids[i];
    else if (kids[i].className === "none") none = kids[i];
  }
  return { rows: rows, gap: gap, none: none };
}
/**
 * THE STATE OF EVERY SESSION THIS PAGE HAS BEEN TOLD ABOUT, keyed by id: `{ state, since }`, and it is the ONE
 * place a dot reads (card t20261104-060017-0253).
 *
 * THE MACHINE NO LONGER PUTS A STATUS WORD IN A ROW. A session's state is said once, by the control frame that
 * states it on every transition (`relay/protocol.ts` `encodeStateFrame`), and the two places this page can
 * hear it are both cheap: a frame on the socket it already holds, and `state` on a row it READ (the first paint,
 * the picker's snapshot) — which is a snapshot of the same fact, not a second announcement.
 *
 * THE MAP IS FILLED FROM BOTH AND ORDERED BY `since`, which is what makes the two safe to receive in either
 * order: a read that was in flight when a frame landed carries an older `since` and loses, and a frame that
 * arrives before the read that describes it wins. `since` is why the number is on the wire at all: it is the
 * only thing that says which account of one state is newer, and the age below is drawn from it on this page's
 * own clock — the passage of time is not a change and must not cost a frame.
 */
var panelStates = {};
/**
 * HOW A PARKED STATE READS - the state, and nothing about how long it has held (card t20261106-151226-dd52 for the
 * history, the owner 2026-11-28 for the ruling).
 *
 * ONE SHAPE: `parked`. There used to be three - "parked · waiting for 4 minutes", "parked since 2026-10-19" and the
 * bare word - and the owner cut the first two (2026-11-28: "no duration on parked - the word alone"), which is the
 * same answer he gave on 2026-11-06 ("parked 后面的时间有必要吗？") when the ladder was already the thing producing
 * "waiting for 498327h" for a session whose instant was missing.
 *
 * A ROW CARRIES THE WORD AND NEVER THE INSTANT (panelLearnState says why: `since` lives in a frame, which says a
 * transition once), so a page opened after the transition - and every page after a loombot restart, where the state
 * tracker's first observation is a baseline and sends no frame at all - has the word and no time, and now it does not
 * need one. `since` is still kept: `panelApplyState` orders two accounts of one state by it.
 */
export function panelParked() {
  // THE STATE AND NOTHING ELSE, because how long it has been parked is a number nobody can act on: a
  // person either knows they walked away or does not care, and the last-activity line below already
  // carries a date for anyone who wants one. The owner asked the question that decided it ("parked 后面
  // 的时间有必要吗？") on 2026-11-06, after this function had briefly grown a minutes/hours/days ladder -
  // and that ladder is what produced "waiting for 498327h" in the first place when an instant was missing.
  return "parked";
}
/**
 * THE DOT CLASS AND THE WORD FOR ONE ROW, from that map.
 *
 * **THE WORD IS THE MACHINE'S, DRAWN AS IT IS** (the owner, 2026-11-28: "show the server's word, delete both
 * foldings"): `idle` (a turn ended, nothing in flight), `thinking` (a provider call is in flight), `running` (a tool
 * executing), `waiting` (the root is in a `wait()` of its own), `parked` (it stopped on a notice and waits for your
 * answer - a question, an interrupt, a TTL expiry, a quarantined turn, a failed compaction: `Registry.stalled`) and
 * `closed` for a session with no worker. The row used to say `busy`, which was the machine's own folding of
 * `thinking` and `running`, and a dot that cannot tell them apart is a dot that cannot tell a long model call from a
 * stuck command.
 *
 * THE DOT'S CLASS IS THE WORD ITSELF, so the stylesheet colours what the row says (`web_panel_css.ts` `.dot.thinking`
 * and `.dot.running` are the same amber, `.dot.parked` the notice colour). `opening` is the one class that is NOT a
 * state: it is a session being started by the press that is on it (`panelWord`).
 *
 * A STATE THIS PAGE HAS NOT HEARD ABOUT YET falls back to the row's own group rather than to `idle`: the row is
 * drawn from the first paint on, and a green `idle` dot on a parked conversation is the lie the whole status line
 * exists to avoid.
 */
/**
 * THE STATE WORD A ROW IS ABOUT, from the row's own fields: `state` when the machine sends it (it does since card
 * t20261104-060017-0253), and otherwise the fields a machine that predates the word fills in - `stalled`, `status`,
 * `running`. ONE function, because a row arrives through three doors (the snapshot, a frame that carries rows, and the
 * answer to a press) and all three must spell the same word; `panelStatus` and `panelLearnState` both read it here.
 */
function panelRowState(w) {
  if (typeof w.state === "string") return w.state;
  if (w.stalled !== undefined && w.stalled !== false && w.stalled !== null) return "parked";
  if (w.status === "closed") return "closed";
  // THE OLDER ROWS A MACHINE THAT PREDATES THE WORD FILLS IN: `busy` was its projection, and the only thing it can
  // honestly become here is the coarser of the two halves it stood for.
  if (w.status === "running" || w.status === "thinking" || w.status === "busy") return "running";
  if (w.status === "idle" || w.status === "waiting") return "idle";
  return w.running === true ? "running" : "closed";
}
function panelStatus(w) {
  // A FRAME'S ACCOUNT COMES FIRST, because it carries `since` and a row does not; the row's own word is what is left
  // when no frame has said anything about this session yet.
  var at = panelStates[w.id];
  // EVERY WORD IS DRAWN AS THE MACHINE SAID IT, dot class and all: `thinking` and `running` are two answers and this
  // row says which one it was given. The TIP is the one place a row may explain a word in more of them.
  var s = at ? at.state : panelRowState(w);
  if (s === "parked") {
    // THE WORD ALONE, WITH NO DURATION (the owner, 2026-11-28 - the same ruling as 2026-11-06, now for the row as
    // well as the status line): how long it has been parked is a number nobody can act on, and the last-activity
    // line already carries a date for anyone who wants one. `panelParked` owns that shape.
    return { dot: "stalled", word: panelParked(), tip: "waits for input" };
  }
  if (s === "closed") return { dot: "closed", word: "closed", tip: "a session nobody started" };
  if (s === "idle") return { dot: "idle", word: "idle", tip: "idle" };
  if (s === "thinking") return { dot: "thinking", word: "thinking", tip: "waiting on the model" };
  if (s === "running") return { dot: "running", word: "running", tip: "a turn in flight" };
  if (s === "waiting") return { dot: "waiting", word: "waiting", tip: "in a wait of its own" };
  // A WORD THIS PAGE DOES NOT KNOW is drawn as itself rather than guessed at: a machine ahead of this page says
  // something, and a row that silently turned it into `idle` would be the drift the one vocabulary exists to stop.
  return { dot: s, word: s, tip: s };
}
/**
 * ONE SIGNAL FROM THE MACHINE: a session's state, and when it began (`{peer:"state",session,state,since}`).
 *
 * ONLY THE NEWER ACCOUNT IS KEPT, by `since` — a frame is sent once per transition, but two paths deliver them
 * (the relay forwards them to its browsers and the machine's own pages hear them on their socket), so a duplicate
 * must draw once and an out-of-order one must draw nothing.
 *
 * ONLY THE ROW IT IS ABOUT IS REBUILT (`panelShow` `changed`), which is the same rule the sessions frame is
 * held to: one dot in a twenty-session list is not a reason to build twenty rows.
 */
export function panelStateOf(id) {
  return panelStates[id] || null;
}
export function panelApplyState(frame) {
  if (!frame || typeof frame.session !== "string") return;
  if (!frame.state || instantAt(frame.since) === null) return;
  // TWO ACCOUNTS OF THE SAME STATE ARE THE CASE `since` ORDERS, and only that case: a frame is sent once per
  // transition but two paths deliver it, so a duplicate must draw once and a reordered one must draw nothing. A
  // DIFFERENT STATE IS A DIFFERENT FACT, and its `since` may well be older than the state it replaced - a turn that
  // failed four minutes ago and is only now reported is `parked since four minutes ago`, not a stale frame. (Lost
  // this on the first pass: `idle since 1s ago` beat `parked since 4m ago`, which is a parked row drawn as idle.)
  var had = panelStates[frame.session];
  if (had && had.state === frame.state && !(frame.since > had.since)) return;
  panelStates[frame.session] = { state: frame.state, since: frame.since };
  var rows = panelRowsSeen || [];
  var changed = {};
  changed[frame.session] = true;
  for (var i = 0; i < rows.length; i++) {
    if (rows[i].id === frame.session) {
      panelShow(rows, panelCurrentSeen, changed);
      return;
    }
  }
  // A SESSION THIS PAGE IS NOT LISTING STILL LEARNS IT: the map is what the row reads when it is drawn, so a
  // row that arrives later (a session created on another device) wears the right dot on its first paint.
  drawPanelWhere(rows, panelCurrentSeen);
}
/**
 * THE AGE IS DRAWN FROM `since` AT EVERY DRAW, AND THIS PAGE STILL HAS NO CLOCK.
 *
 * The machine sends the instant a state began ONCE, per transition, and the page turns it into "waiting for 4m" when
 * it draws. A timer that re-drew the sentence every minute would be the 3-second poll this tree deleted, under
 * another name — `tests/loombot_panel_test.ts` asserts a served page starts NO interval — and the passage of time is
 * not a change anybody has to be told about: the number is right at the next nudge, the next read and the next
 * return to the tab, which is when a person is looking at it again anyway.
 */
/**
 * WHAT A ROW IS DOING WHILE IT IS BEING OPENED — `opening` — or null when it is not (panelOpening).
 *
 * A RUNNING ROW IS NEVER `opening`: the guard is `!w.running`, so the moment the server's row says the
 * session is up, the row says what the server says. The two renderers that show a row's word (the row
 * itself, and the phone's current-session line) read it here, so they cannot drift.
 */
function panelWord(w) {
  return panelOpening !== null && w.id === panelOpening && !w.running ? "opening" : null;
}
/** THE LINE between the running agents and the closed ones (Xiaohu, 2026-09-25). */
function panelGapNode() {
  var gap = document.createElement("div");
  gap.className = "wsgap";
  gap.setAttribute("role", "separator");
  return gap;
}
/** What a list with nothing in it says. */
function panelNoneNode() {
  var none = document.createElement("div");
  none.className = "none";
  none.textContent = "no sessions yet — start one";
  return none;
}
/**
 * THE LIST, RECONCILED — the ONE renderer, and the reason the snapshot and the frame cannot drift
 * (2026-10-22, card t20261022-t20261023-031657-add6).
 *
 * `changed` says which rows must be REBUILT: a map of ids for a frame's rows, and `null` when every row is to
 * be (the first paint, and a full read). EVERYTHING ELSE ON SCREEN IS REUSED, and that is the whole point of
 * this function: before it, one status change in a twenty-session list emptied `#wslist` and built twenty
 * rows again — ~200 nodes for a dot and a word — which is the DOM half of the cost the frame's rows just
 * removed from the wire. Now it builds the row that moved and leaves the other nineteen alone.
 *
 * THE ORDER IS CHECKED RATHER THAN ASSUMED. The server sorts the rows and does not send the stamp it sorts
 * by, so `panelPlace` puts a row from a frame where its group says it goes and this pass moves only the nodes
 * that are actually out of place — in the common case, a status flip that keeps its row where it was, NOTHING
 * moves and no node is created except that one row's.
 *
 * THE DIVIDER AND THE EMPTY LINE ARE PLAIN NODES IN THE SAME SEQUENCE rather than special cases bolted on:
 * the divider goes exactly where `running` turns false, which is what leaves it out when either group is
 * empty, and a line under nothing is noise.
 */
function panelReconcile(list, rows, currentId, changed) {
  var hadFocus = panelFocusKey();
  var screens = panelScreens(list);
  // ① THE NODES THIS PANEL SHOULD BE SHOWING, built only where it has to be.
  var nodes = [];
  for (var n = 0; n < rows.length; n++) {
    var row = rows[n];
    var reused = changed !== null && !changed[row.id] ? screens.rows[row.id] : null;
    var node = reused;
    if (!node) {
      node = panelRow(row, row.id === currentId);
      // WHAT A PATCH FINDS ITS ROW BY, and what `panelScreens` reads back. One attribute, set where the row
      // is built, so the two renderers cannot disagree about how a node is named.
      node.setAttribute("data-id", row.id);
    }
    nodes.push(node);
  }
  // ② THE SEQUENCE the list should be, in order.
  var sequence = [];
  if (!rows.length) sequence.push(screens.none || panelNoneNode());
  for (var q = 0; q < nodes.length; q++) {
    if (q > 0 && rows[q - 1].running && !rows[q].running) {
      sequence.push(screens.gap || panelGapNode());
      // ONE DIVIDER, however many places it could be said: taking it out of the pool is what keeps a second
      // one from being built if the rows say the same thing twice.
      screens.gap = null;
    }
    sequence.push(nodes[q]);
  }
  // ③ WHAT IS NOT IN THAT SEQUENCE LEAVES FIRST, because a removal shifts every index after it.
  var kids = list.children || [];
  for (var d = kids.length - 1; d >= 0; d--) {
    if (sequence.indexOf(kids[d]) < 0) list.removeChild(kids[d]);
  }
  // ④ AND THEN ONLY WHAT IS OUT OF PLACE MOVES.
  kids = list.children || [];
  for (var s = 0; s < sequence.length; s++) {
    if (kids[s] === sequence[s]) continue;
    list.insertBefore(sequence[s], kids[s] || null);
    kids = list.children || [];
  }
  if (hadFocus) panelRefocus(list, hadFocus);
}
/**
 * THE PANEL ITSELF, from whichever path got here: the rows to show, which of them to rebuild, and the two
 * small readouts beside the list — the attention badge, and the line naming the session you are on.
 */
function panelShow(rows, currentId, changed) {
  panelRowsSeen = rows;
  panelCurrentSeen = currentId;
  // A ROW THAT IS NOW RUNNING IS NOT OPENING ANY MORE, and this is the ONE place it can be said: every
  // row reaches the screen through here — a read, a frame, and the answer to the open itself — so a
  // session that started under its own steam (the socket this switch opened reached `registry.open`
  // first) stops saying `opening` in the very pass that draws what it says instead. Cleared BEFORE the
  // nodes are built, or the row would be rebuilt still wearing the old word.
  for (var o = 0; o < rows.length && panelOpening !== null; o++) {
    if (rows[o].id === panelOpening && rows[o].running) panelOpening = null;
  }
  drawPanelMark(rows);
  drawPanelWhere(rows, currentId);
  var list = document.getElementById("wslist");
  if (list) panelReconcile(list, rows, currentId, changed);
  // THE PICKER'S OWN LIST, from the same rows (card t20261123-213253-de24): every path that draws the panel
  // comes through here — the served first paint, a read, and a frame — so the welcome cannot come to show a
  // session the sidebar has already dropped.
  drawWelcome(rows);
  // AND AN OPEN ROW MENU IS PLACED LAST, once its row is in the document and has a box (panelPlaceSheet).
  if (panelMenuFor !== null) panelPlaceSheet();
}
/**
 * WHAT A `sessions` FRAME DOES NOW: the rows that moved, and the ids that are GONE (2026-10-22, card
 * t20261022-t20261023-031657-add6).
 *
 * IT USED TO BE A NAME AND A FULL READ, which is where the cost lived: O(N) bytes and O(N) DOM for one status
 * flip. Now the frame carries its rows, this applies them through `applyRow`, and `panelShow` rebuilds ONLY
 * the rows in `changed`.
 *
 * A REMOVAL IS THE HALF A NAME COULD NOT DO: with a pointer, a deleted session disappeared because the next
 * full read did not contain it. A patch has nothing to compare, so the frame says `gone` and the row is
 * dropped here — no read, and no wait for the next tick.
 *
 * A FRAME THAT CHANGES NOTHING DRAWS NOTHING: `applyRow` refusing every row (all older) and no id gone is the
 * ordinary case for a duplicate, and a redraw there would be the cost this exists to remove.
 */
export function panelApplyFrame(rows, gone) {
  var next = panelRowsSeen.slice();
  var changed = {};
  var touched = false;
  var list = rows || [];
  for (var i = 0; i < list.length; i++) {
    var at = -1;
    for (var j = 0; j < next.length; j++) {
      if (next[j].id === list[i].id) {
        at = j;
        break;
      }
    }
    if (at < 0) {
      // A ROW THIS PAGE HAS NOT SEEN STILL TEACHES ITS STATE (card t20261107-033909-4884): a session
      // created on another device, or one whose row was dropped and comes back, reached the list through
      // `panelPlace` and skipped the one function that remembers a state - and nothing re-reads the list
      // since the poll was deleted, so that session's state was never learned at all.
      panelLearnState(list[i]);
      panelPlace(next, list[i]);
      changed[list[i].id] = true;
      touched = true;
      continue;
    }
    var kept = applyRow(next, list[i]);
    if (kept === next[at]) continue;
    // A ROW THAT CHANGED GROUPS MOVES WITH IT: the line between running and closed is the only thing that
    // makes the order more than decoration.
    var moved = Boolean(kept.running) !== Boolean(next[at].running);
    next[at] = kept;
    changed[kept.id] = true;
    if (moved) {
      next.splice(at, 1);
      panelPlace(next, kept);
    }
    touched = true;
  }
  var dropped = gone || [];
  for (var g = 0; g < dropped.length; g++) {
    for (var k = 0; k < next.length; k++) {
      if (next[k].id !== dropped[g]) continue;
      next.splice(k, 1);
      touched = true;
      break;
    }
  }
  if (!touched) return;
  panelShow(next, panelCurrentSeen, changed);
}
/**
 * THE LIST, DRAWN WHOLE — the first paint, the full read, and a row's own menu opening over the list. A frame
 * does NOT come through here with its rows: it has some of the list, and `panelApplyFrame` patches those.
 *
 * EVERY ROW IT DRAWS IS STILL APPLIED THROUGH `applyRow`, even though a snapshot is the whole truth: a read
 * that was in flight when a frame landed is a snapshot of an older list, and drawing it over the newer row
 * would be the drift this card is about.
 */
/**
 * THE CURRENT ROW, MOVED WITHOUT REDRAWING THE LIST (2026-10-22, card t20261021-041736-11b3).
 *
 * A switch inside the document must not rebuild the sidebar: the rows on screen are already right, and the
 * only thing that changed is which of them is `here`. `drawPanel` is the wrong tool for that -- it rebuilds
 * every row (its `changed` is null) -- and a list that blinks on its way to saying one thing differently is
 * the wait moved rather than deleted, which is the one outcome the card refuses.
 *
 * IT READS THE ID OFF THE NODE (`data-id`, set where the row is built) for the reason `panelScreens` does:
 * the DOM is what is on screen, and a second record of which node is which row is how the two come to
 * disagree.
 */
export function panelCurrent(currentId) {
  panelCurrentSeen = currentId;
  var list = document.getElementById("wslist");
  if (list) {
    var kids = list.children || [];
    for (var i = 0; i < kids.length; i++) {
      var node = kids[i];
      var id = node.getAttribute ? node.getAttribute("data-id") : null;
      if (!id) continue;
      var cls = ("" + (node.className || "")).split(" ");
      var at = cls.indexOf("current");
      var here = id === currentId;
      if (here && at < 0) cls.push("current");
      if (!here && at >= 0) cls.splice(at, 1);
      node.className = cls.join(" ");
    }
  }
  // **AND THE DOOR TO THE PICKER IS THE PAGE YOU ARE ON WHILE YOU ARE ON THE PICKER** (the owner's phone,
  // 2026-11-24). Pressing "new session…" marks it `.current` — the dim "here" style — because that press was
  // written for a link that LEAVES the page: the arriving document takes the mark back (closesDrawer, below).
  // An in-page switch into a session arrives NOWHERE, so the mark stayed on the door and the sidebar showed
  // two current entries: the picker's door and the session actually on screen. The switch knows its id —
  // that is what this function is given — so the mark is set from it, in the one place that moves the mark
  // without redrawing the list.
  var door = document.getElementById("newsession");
  if (door) {
    if (currentId === "new") door.classList.add("current");
    else door.classList.remove("current");
  }
  drawPanelWhere(panelRowsSeen, currentId);
  drawMenu();
}
export function drawPanel(rows, currentId) {
  var drawn = [];
  for (var k = 0; k < rows.length; k++) {
    // A SESSION THIS PAGE HAS BEEN TOLD IS GONE IS NOT DRAWN AGAIN, whoever lists it: a read and a pushed
    // frame are both the machine's last word, and the last word can be one redraw older than the refusal
    // that dropped the row (`forgetSession`).
    if (panelGone[rows[k].id]) continue;
    drawn.push(applyRow(panelRowsSeen, rows[k]));
  }
  panelShow(drawn, currentId, null);
}
/**
 * ONE ROW REBUILT AND NOTHING ELSE ON THE PANEL — what a change of WORD costs (`panelReconcile`).
 */
export function panelRedrawRow(id) {
  var changed = {};
  changed[id] = true;
  panelShow(panelRowsSeen, panelCurrentSeen, changed);
}
/**
 * A START THAT WAS REFUSED, SAID WHERE A PERSON IS LOOKING (card t20261024-181820-e632).
 *
 * `panelOpen`'s answer is the row the press was promised, and a machine that answers with anything else —
 * a route the running loombot does not have, a session it cannot start, a wire that failed — used to leave
 * the row where the press found it: pressed, boxed, and mute. The machine's words go into BOTH slots
 * `panelMsgDoor` writes, TEXT ONLY (no door here — the machine's sentence is the whole of it): the
 * composer's line, which is the slot a phone has on screen (`#panelmsg` is inside the drawer, shut), and
 * the panel's line, which is the record that survives the conversation's next word.
 */
function panelOpenSaid(id, text) {
  var row = null;
  for (var i = 0; i < panelRowsSeen.length; i++) {
    if (panelRowsSeen[i].id === id) row = panelRowsSeen[i];
  }
  panelSays("could not start" + (row && row.title ? " " + row.title : "") + ": " + text);
}
/**
 * A ROW THAT SAID IT WAS `closed` IS STARTED BY A SWITCH (card t20261024-035214-0959).
 *
 * `POST /session/<id>/open` IS THE SERVER'S HALF: `registry.open()`, the same call a press on a row reaches
 * through `GET /session/<id>` and through the session's own socket. A SWITCH INSIDE THE DOCUMENT (`switchTo`,
 * `client/conversation.js`) is a third way to arrive at a session, and it is the one that does not ASK
 * for the session to be started: the row it arrives at was reported still labelled `closed` on the
 * relay home, where a switch in the page is the only kind of switch there is (Xiaohu, card
 * t20261024-035214-0959: the current row wearing `closed` under a divider that means 'not running',
 * which reads as a broken page). So the press asks, explicitly, and the answer is the row.
 *
 * THE ANSWER IS THE ROW (`{ ok, row }`, the same projection and `rev` as the list), and it is APPLIED
 * here: the page draws the truth it asked for instead of waiting for the next nudge, and the row stops
 * saying `opening` in the same pass.
 *
 * NOTHING IS ASKED FOR A ROW THAT SAYS IT IS RUNNING. Pressing a running agent must not move its row
 * (Xiaohu, 2026-09-25): the route is idempotent anyway, and a page that does not ask cannot be wrong.
 * The same line is what makes the machine's own home the harmless case rather than a special one — there
 * the document that was loaded has already opened the session, so this is a second `open()` of a running
 * one: the row it already is, and no stamp (`loombot/registry.ts` `startedAt`).
 *
 * CALLED FROM `switchTo` AND NOWHERE ELSE. A press that loads a document needs none of this — the server
 * starts the session as it serves the page — and a row this page has never seen is not the page's to
 * start: the socket the switch opens asks `/session/<id>/ws`, which opens it too.
 *
 * THE REFUSAL IS SAID (card t20261024-181820-e632), never swallowed: a machine that answers anything but
 * the row — a route it does not have, a session it cannot start, a wire that fails — is spoken where the
 * person reads (`panelOpenSaid`), and the row goes back to what the machine last said it is. The one
 * sentence the page writes itself is the 404 the machine did not spell: an OLDER loombot answers the bare
 * word `not found` (the old fallthrough, loombot/routes.ts) where the route's own 404 says
 * `no such session: <id>`. The page and the machine deploy in two acts — the bundle at the edge, the
 * daemon a process somebody started and restarts when they please — so a machine older than this page is
 * a PERMANENT world to speak into, and that sentence actuates: update loombot on the machine.
 */
export async function panelOpen(id) {
  if (!id || id === "new" || panelOpening === id) return;
  var arriving = null;
  for (var i = 0; i < panelRowsSeen.length; i++) {
    if (panelRowsSeen[i].id === id) arriving = panelRowsSeen[i];
  }
  if (!arriving || arriving.running) return;
  // THE WORD FIRST, BEFORE THE REQUEST: the press is what the reader is looking at, and the round trip is
  // the thing being covered up.
  panelOpening = id;
  panelRedrawRow(id);
  var row = null;
  var said = "";
  try {
    var res = await authedFetch("/session/" + encodeURIComponent(id) + "/open", { method: "POST" });
    // A 401 THAT COULD NOT BE RENEWED IS THE PAGE ON ITS WAY TO THE DOOR: there is no body to read, the row
    // keeps whatever the last read said, and the page says nothing — it is leaving.
    if (res !== null) {
      if (!res.ok) {
        // THE MACHINE'S OWN WORDS: every refusal this route answers is a TEXT body that names itself
        // (loombot/routes.ts — "no such session", "cannot open", the 403 name and origin refusals). The body
        // is the sentence; the page adds none of its own but the one case the body cannot name.
        said = (await res.text().catch(function () {
          return "";
        })).replace(/\s+/g, " ").trim();
        // **A 404 THE MACHINE DID NOT SPELL IS AN OLDER MACHINE.** A loombot without this route falls through
        // to the generic 404, whose body is the bare word `not found`; the route's own 404 says
        // `no such session: <id>` (loombot/routes.ts). The status code cannot tell the two apart; the body can.
        if (res.status === 404 && said === "not found") {
          said =
            "this machine answered 'not found' for the start route — it is running an older loombot; " +
            "update loombot on the machine (restart it) and press again";
        }
      } else {
        var got = await res.json().catch(function () {
          return null;
        });
        if (got && got.ok && got.row && got.row.id === id) row = got.row;
        else said = "the machine answered the start without this session's row";
      }
    }
  } catch (e) {
    // NO ANSWER AT ALL: the wire failed — the machine is gone, the tunnel is down, the request died. What
    // the page knows is that nothing started, and it says so instead of leaving the press mute.
    said = "the machine could not be reached" + (e && e.message ? " (" + e.message + ")" : "");
  }
  // THE ROW THAT CLEARED IT FIRST WINS: a frame or a read may have arrived while this was in flight, and
  // it has already drawn the truth — so this redraws nothing.
  if (panelOpening !== id) return;
  panelOpening = null;
  if (row) panelApplyFrame([row], null);
  // A REFUSAL IS SAID, NEVER SWALLOWED (card t20261024-181820-e632): the row goes back to what the machine
  // last said it is — true — and the sentence goes where a person reads. The difference between "pressed
  // and nothing happened" and an answer.
  else if (said) panelOpenSaid(id, said);
  panelRedrawRow(id);
}
/**
 * A 401 IS NOT A LOGOUT, AND A PAGE THAT RE-READS ITS LIST MUST NOT RELOAD ITSELF (2026-10-06, when
 * the panel's three-second poll was what met it).
 *
 * The session cookie is a Max-Age - fifteen minutes, loombot/auth.ts - and this read is a fetch() whose
 * Accept header is a bare star, so the guard answers a 401 rather than a 303 to the door: a form is
 * useless to a fetch (auth.ts, wantsHtml). Until now that 401 was answered with a navigation to the door
 * - a FULL PAGE LOAD, on a page nobody had asked to reload. The door then signed the device back in
 * silently and returned to the same screen, which is what "the page refreshed itself" looked like from
 * the outside; what it really cost was every unsubmitted keystroke in the composer, and a redraw of a
 * page nothing had asked to redraw.
 *
 * SO A 401 IS ANSWERED WHERE IT HAPPENS: the device signs itself back in, in the background, with the key
 * this browser already holds and the same bytes the pairing page runs (client/device.js). The
 * page leaves only when the door is the only thing that can help: no stored key, a challenge the server
 * refused, or a session that is STILL refused after a renewal.
 *
 * ONE RENEWAL AT A TIME. A redraw and a verb can meet a 401 in the same second, and two sign-ins would
 * mint two sessions for one device.
 */
// THE RENEWAL IS THE PLATFORM'S (`platform.js` `renew`): where a session can be got back from is
// different in each home, and the in-flight promise belongs with it rather than here.
function renewSession() {
  return platform.renew();
}
/**
 * THE ONE PLACE THIS PAGE LEAVES, and the only thing that ever sends it there: nothing here can get the
 * session back. The next= parameter carries where you WERE, so the door puts you back on the same screen
 * rather than at the home page. The server validates it as a local path; this only has to send it.
 */
function leaveForDoor() {
  // STOPPING A PAGE'S OWN TIMER IS THIS PAGE'S BUSINESS; THE ADDRESS IS THE PLATFORM'S.
  if (panelTimer) clearInterval(panelTimer);
  var door = platform.doorUrl();
  if (door === null) return;
  location.href = door + "?next=" +
    encodeURIComponent(location.pathname + location.search);
}
/**
 * ONE REQUEST, WITH A 401 ANSWERED BY RENEWING THE SESSION RATHER THAN BY LEAVING THE PAGE.
 *
 * Returns the only response a caller may READ, or null when the page is on its way to the door - which is
 * the caller's cue to stop rather than to parse a 401 body as JSON.
 *
 * The repeat after a renewal is not a replay of anything that happened: the guard runs ahead of every
 * route (serve.ts), so a request that came back 401 never reached one. A SECOND 401 after a renewal is the
 * door refusing the session it has just planted, which is nothing this page can fix.
 */
export async function authedFetch(url, init) {
  var res = await platform.send(url, init);
  if (res.status !== 401) return res;
  var back = await renewSession();
  if (!back.ok) {
    leaveForDoor();
    return null;
  }
  var again = await platform.send(url, init);
  if (again.status === 401) {
    leaveForDoor();
    return null;
  }
  return again;
}
/**
 * ============ WHAT A SESSION'S REFUSAL IS ABOUT (card t20261106-181205-staletab) ============
 *
 * THE OWNER'S CONSOLE, from one action -- he switched to a tab -- and three lines:
 *
 *   GET /session/20261015T170910/apps   401    <- refreshTabs <- switchTo
 *   WS  /session/20261015T170910/ws     failed <- openConversationSocket <- replaceSocket <- switchTo
 *   GET /session/20261015T170910/ws     401    <- onClose
 *
 * THE SESSION WAS THREE WEEKS OLD and loombot no longer had it, which is ONE fact; the 401s were ANOTHER, and
 * telling them apart is the whole of the code below. A session this machine does not have answers 404 and
 * says so (`loombot/routes.ts`: `/session/<id>/apps` and `/session/<id>/ws` both answer `no such session: <id>`). A 401 is
 * never about a session at all: it is the GUARD (`loombot/auth.ts`), which answers it when the browser's cookie
 * is not a live one -- and that cookie is dead after fifteen minutes of idleness (`SESSION_TTL_MS`) and after
 * EVERY loombot restart, because loombot's cookie table is memory. A 403 is the third thing: the door refused the
 * NAME the request was made under (`originAndHostRefusal`), or the edge refused this browser for that device.
 *
 * SO NEITHER THE TAB NOR THE COOKIE WAS HANDLED, and the three console lines are what that looks like.
 * `refreshTabs` dropped a 404 on the floor, so the strip simply never arrived and the tab was never dropped.
 * `onClose` asked its question with the raw `platform.send`, so a dead cookie got a 401 and the page retried
 * it for ever, backing off to 15 s: one socket and one GET per redraw, on a session that was never coming
 * back. A REFUSAL IS AN ANSWER: it is said once, and it is not retried.
 *
 * THE THREE KINDS, and the one thing each one licenses:
 *
 *   gone         the machine does not have this id and never will (ids are retired, not reused). The tab and
 *                every saved list keyed by it are DROPPED in the same step, and nothing asks again.
 *   not-allowed  the machine has it and will not serve it to THIS browser. The tab STAYS: it is not gone, and
 *                dropping it would throw away the only address of a session the person may still reach from
 *                another door. The page says which of the two it is, in its own words.
 *   signed-out   the cookie is dead and the renewal could not bring it back. `authedFetch` has already sent
 *                the page to the door by the time a caller sees this, so there is nothing left to say.
 */

export var SESSION_GONE = "gone";
export var SESSION_SIGNED_OUT = "signed-out";
export var SESSION_NOT_ALLOWED = "not-allowed";
/**
 * WHAT THE PAGE SAYS ITSELF, when the machine's own words are not enough to act on: one sentence per kind,
 * written where the person is looking, and written ONCE -- a refusal is an answer and not a state to be
 * re-said on every redraw. The gone sentence IS the one `client/conversation.js` `deleted()` says, quoted
 * here rather than worded again: two sentences for one fact is how they come to disagree.
 */
export var SESSION_SAID = {
  "gone": "this session was deleted — start a new one from the panel",
  "signed-out": "this browser is not signed in to this machine — open /pairing to sign in again",
  "not-allowed": "this browser may not open that session",
};
/**
 * A STATUS, READ AS WHAT IT SAYS ABOUT A SESSION -- or `null` when it says nothing about one.
 *
 * THE SPLIT IS THE SERVER'S, NOT THIS PAGE'S, which is why this is a table and not a guess: 404 is
 * `hasSession` saying no (`loombot/routes.ts`), 401 is the guard saying not-you, 403 is the door refusing the
 * name. Everything else -- 426 (a live socket, asked a plain GET), 5xx, a wire that failed -- is not an
 * answer about the session, and a page that read it as one would drop a tab over a loombot restart.
 */
export function refusalKind(status) {
  if (status === 404) return SESSION_GONE;
  if (status === 401) return SESSION_SIGNED_OUT;
  if (status === 403) return SESSION_NOT_ALLOWED;
  return null;
}
/**
 * THE SESSIONS THIS PAGE HAS BEEN TOLD ARE GONE, for the rest of this visit.
 *
 * A REFUSAL IS AN ANSWER AND NOT A STATE TO RE-ASK: an id is retired rather than handed on
 * (`loombot/registry.ts` `adopt`), so a 404 cannot come right later, and the page that asks again is the page
 * that makes one request per switch and one more per redraw for ever. `switchTo` reads this before it asks or
 * dials, `onClose` before it probes or retries, and `drawPanel` so a read still listing the id cannot put the
 * row back.
 */
var panelGone = {};
export function goneFromPanel(id) {
  return !!id && panelGone[id] === true;
}
/**
 * DROP THIS SESSION FROM EVERYTHING THIS BROWSER KEEPS ABOUT IT -- in ONE step, with no dialog.
 *
 * THE ID LIVED IN FOUR PLACES and none of them was ever cleaned when a session went: the machine's
 * `deleteSession` removes the row, and nothing reaches the browser about a tab that is not the one on screen.
 *
 *   sessionStorage["loom.apps.<id>"]   the apps that were open on it (`client/conversation.js`)
 *   localStorage["loom.draft.<id>"]    the half-written message in its composer
 *   localStorage["loom.chips.<id>"]    the pictures that message had attached
 *   the panel's own row list           what a read or a pushed frame last drew
 *
 * The first is the SAVED LIST the restore reads, and this is the half that makes "verified before it is
 * drawn" true on the next load as well as this one: a restore can only mount apps the machine just listed,
 * and the saved entry for a session that no longer exists is not a tab waiting to come back, it is a leak.
 */
export function forgetSession(id) {
  if (!id || id === "new") return;
  panelGone[id] = true;
  try {
    sessionStorage.removeItem("loom.apps." + id);
  } catch { /* no sessionStorage (private mode): there was no saved list to remove */ }
  try {
    localStorage.removeItem("loom.draft." + id);
    localStorage.removeItem("loom.chips." + id);
  } catch { /* no localStorage (private mode): nothing was saved to remove */ }
  // AND THE ROW, if this page is still drawing one: the machine's next read drops it anyway, and a row that
  // stays until then is a row somebody can press.
  var drawn = false;
  for (var i = 0; i < panelRowsSeen.length; i++) if (panelRowsSeen[i].id === id) drawn = true;
  if (drawn) drawPanel(panelRowsSeen, panelCurrentSeen);
}
/**
 * ONE SENTENCE ABOUT A SESSION, in the panel's own words, in the two slots a person is looking at: the
 * composer's line on a phone (where `#panelmsg` is inside the drawer, shut) and the panel's own line, which
 * is the record that survives the conversation's next word. `panelOpenSaid` writes through this, so there is
 * one place that decides where a page speaks.
 */
function panelSays(text) {
  drawDoor(document.getElementById("panelmsg"), text, null, "err");
  drawDoor(document.getElementById("composermsg"), text, null, "");
}

/**
 * ONE READ OF THE LIST IN FLIGHT AT A TIME, AND ONE MORE IF SOMETHING WAS ASKED FOR WHILE IT RAN
 * (2026-10-22, card t20261022-t20261023-031657-add6).
 *
 * THIS IS NOT ABOUT THE SOCKET'S NUDGES, and the distinction is the whole reason it is five lines: a
 * `sessions` frame now carries the row and its `rev` (`loombot/routes.ts`), so a status change costs zero
 * reads. What arrives here unmetered is the page asking for ITSELF: rename, delete and model-save each end
 * in a re-read, and a person tidying up their list makes several of those inside a second -- three reads
 * of the whole list, three redraws of every row, for a screen that only ever shows the last one. Plus the
 * fallback: a frame the page cannot apply falls back to a full read.
 *
 * SO: WHILE A READ IS OUTSTANDING, a second request is REMEMBERED rather than issued (`panelReadWanted`),
 * and re-read ONCE when it lands. No window and no timer -- this bounds the reads by the reads, not by the
 * event rate, and adds no delay to the one case that matters (a single rename still reads, and draws, at
 * once).
 *
 * THE CALLERS SHARE ONE PROMISE (`panelReadBatch`). A caller that awaits this function -- the redraw after
 * a rename, a page's own catch-up, a test -- waits for the read that COVERS its call, including the
 * trailing one, so absorbing a request can never be observed as "the list I asked for never arrived".
 */
var panelReadInFlight = false;
/** A read was asked for while one was outstanding: do one more when it lands. */
var panelReadWanted = false;
/** Which session the pending read is for: the LAST caller's, because the newest page wins. */
var panelReadTarget = null;
/** The read that will cover the callers waiting on it now: `{ promise, done }`, or null. */
var panelReadBatch = null;
function panelBatch() {
  if (!panelReadBatch) {
    var done;
    var promise = new Promise(function (r) {
      done = r;
    });
    panelReadBatch = { promise: promise, done: done };
  }
  return panelReadBatch;
}
function panelEndBatch() {
  var b = panelReadBatch;
  panelReadBatch = null;
  if (b) b.done();
}
async function panelRead() {
  panelReadInFlight = true;
  try {
    do {
      // THIS READ COVERS EVERY REQUEST THAT ARRIVED BEFORE IT BEGAN. One that arrives after this line is
      // answered by the next turn of the loop, and there is no await between here and the flag being read.
      panelReadWanted = false;
      var res = await authedFetch("/apis/sessions");
      // A NULL IS THE DOOR: `authedFetch` has sent the page there, so there is nothing to draw.
      if (res === null) return;
      drawPanel(await res.json(), panelReadTarget);
    } while (panelReadWanted);
  } catch {
    /* a failed read leaves the last good panel on screen, which is better than emptying it */
  } finally {
    panelReadInFlight = false;
    panelEndBatch();
  }
}
export function refreshPanel(currentId) {
  // AN OPEN RENAME PAUSES THE REDRAW, and this is the one line that keeps the list still under the dialog:
  // the redraw rebuilds every row from scratch, so one arriving while you type would move the row you are
  // renaming (and, on a phone, drop the keyboard). The list catches up on the redraw after Save or Cancel
  // -- both of which call this function again.
  if (panelRenaming !== null) return Promise.resolve();
  // AND SO DOES AN OPEN MODEL DIALOG, for the same reason and one of its own: the redraw rebuilds every
  // row from scratch, and the dialog names the session it is for (the row it was opened from). The list
  // catches up on the redraw after Save or Cancel, both of which call this function again.
  if (panelModelFor !== null) return Promise.resolve();
  // A RENEWAL IS ALREADY IN FLIGHT, so this read has nothing to ask: the one that found the session gone
  // is the one waiting for the answer, and a fetch here would only queue another 401 behind it.
  if (platform.renewing()) return Promise.resolve();
  panelReadTarget = currentId;
  var batch = panelBatch();
  if (panelReadInFlight) {
    panelReadWanted = true;
    return batch.promise;
  }
  panelRead();
  return batch.promise;
}
// Held so a page's own timer can be stopped on the way to the door. Set by whichever page started one.
var panelTimer = null;

/**
 * THE PANEL'S TIMER, AS A PAGE SETS IT: a page's own clock, over its OWN current id (and the conversation
 * page also refreshes its tab strip), with the handle kept here so it can be stopped on the way to the
 * door (`leaveForDoor`). NO PAGE IN THIS TREE SETS ONE ANY MORE -- the 3-second poll is deleted from both
 * (2026-10-19 and 2026-10-20) and the conversation page says so where it nulls the handle -- so what is
 * left of this setter is the door's clear, and the rule below.
 *
 * A SETTER RATHER THAN AN EXPORTED `panelTimer`, and that is not tidiness: an imported binding cannot be
 * assigned to, so `panelTimer = setInterval(...)` -- which is what a page's own script said until the poll
 * went -- is a TypeError the moment the page's code is a module. The value and the moment are unchanged.
 */
export function setPanelTimer(handle) {
  panelTimer = handle;
}
// THE SESSIONS AS OF THIS REQUEST, written in by the server (see panelBootLine in page_boot.ts). null
// when nothing replaced the line, which is a page served straight out of the module: then the panel arrives
// with the first read, exactly as it did before there was a first paint.
/**
 * The panel, drawn from the served page, before anything is fetched.
 *
 * Each page calls it with its OWN current id — the session page with the one it is showing, the home page
 * with null — which is the only thing that differs between the two, and the same argument they pass to
 * refreshPanel. One renderer either way: this is drawPanel, the same function refreshPanel calls.
 */
export function panelFirstPaint(currentId) {
  // *** THE GREETING IS DRAWN EVEN WHEN THERE IS NOTHING TO LIST (owner, 2026-12-09, with a screenshot: an EMPTY
  // welcome card while the page said `connecting…`). ***
  //
  // It used to run `drawPanel` only when the served page carried rows - so a machine with NO sessions, and any
  // page arriving before its first frame, drew no card at all: `welcome to loom` and the two sentences that say
  // what to do are COPY, not a fact about the rows, and they were moved out of the served bytes into
  // `drawWelcomeWords` (2026-12-06). An empty box where the greeting belongs is that move's cost, and it is the
  // rule this file keeps elsewhere: EMPTY MUST NEVER BE JUDGED GOOD.
  //
  // One renderer either way - `drawPanel` is what `refreshPanel` calls - and `[]` is its honest answer when the
  // page was served no rows: `drawWelcome` draws the words first and then draws no list, which is what a machine
  // nobody has used yet should say.
  drawPanel(panelBoot ?? [], currentId);
}
/**
 * ==================================================================================================
 * THE MODEL, AND THE SETTINGS PAGE IT LIVES ON (milestone 3 of 'tracking:provider-management').
 *
 * ONE PLACE, AND IT IS A PLACE. The sidebar's control is a LINK to /settings, which is a real document
 * with a real URL: it can be pasted, reloaded, bookmarked and reached by Back, with no history code in this
 * script at all. The form was a sheet over whatever page you were on, and a sheet cannot be linked to -
 * 'where do I change the model' is a question that should have an address.
 *
 * THE LABEL IS THE STATE, on every page: 'model: <name>', or 'add model' until something resolves. A LINK
 * rather than a button with a handler, so cmd-click, middle-click and 'copy link address' all work.
 *
 * THE FIRST RUN IS A NAVIGATION AND NOT A DIALOG: a machine with nothing saved and nothing resolving is
 * SENT to /settings, from the state the server EMBEDDED in the page ('PROVIDER_BOOT' below, written by
 * 'embedProviderBoot') - so it happens at first paint rather than after a round trip. A machine that is
 * already configured never sees it, and a page that IS /settings is never sent to itself.
 *
 * THE FORM SPEAKS THE CONFIG FILE'S OWN LANGUAGE: name, protocol, model, baseUrl, keyEntry, then the two
 * numbers - and the ENDPOINT COMES BEFORE THE KEY VARIABLE because it DECIDES it: a
 * service is an endpoint first, and the key variable that goes with it follows. A PROTOCOL owns its default
 * endpoint and its default key variable, and both are stated as PLACEHOLDERS rather than written into the
 * form as values - a default nobody chose is a field in a file that says something untrue about who picked
 * it. The SERVICES (below) are the other half of the same idea: the datalist under the baseUrl box is keyed
 * by protocol, and choosing one fills BOTH boxes.
 *
 * THE FIVE ROUTES IT TALKS TO are page-agnostic ('loombot/provider_api.ts'), and 'delete' is the one that
 * removes an entry - the default with it when the default named it. Three rules are visible in what this
 * code does NOT do, which is the only place a page can hold them: it never renders a key (the state carries
 * SET / NOT SET and a source, and nothing else), it CLEARS the field the moment a key has been sent, and it
 * prints the OVERRIDE NOTICE the server sends rather than inventing one of its own.
 * ==================================================================================================
 */
// WRITTEN IN BY THE SERVER, like PANEL_BOOT above it: null when nothing replaced the line, and then the
// first fetch fills it in.
// ---------------------------------------------------------------------------------------------------
// **THE ONE DIALOG, AND THE ONLY PLACE IN THIS TREE THAT BUILDS A DIALOG** (the owner, 2026-11-28).
//
// THERE WERE THREE, HAND-BUILT ONE AT A TIME: the session's rename card (.renamescrim/.renamecard, 2026-10-02),
// the session's model picker (.modelscrim/.modelcard, 2026-10-11), and the settings page's sheet
// (.sheetcover/.sheetcard, 2026-11-27) -- and the last of them was pinned to the BOTTOM of the page's own scroll
// box, so a phone's keyboard pushed the card, and the two controls on it, below the visible area. That is the bug
// he photographed. The SURVIVOR IS THE RENAME CARD'S SHAPE, centred in what the person can actually see.
//
// SO: ONE FUNCTION BUILDS THE ONE CARD (dialogBuild, below), and every dialog on every page is it -- rename a
// session, pick a session's model, add and edit a model, add and edit a value, and every destructive confirm.
// What varies is the arguments and nothing else: a title, a body, the action's word, whether the action destroys
// something, and what it does. A caller that seems to need a THIRD control has a design question, not an escape
// hatch -- and tests/loombot_panel_test.ts counts the builders, so a second one cannot arrive quietly.
//
// **FOUR THINGS, AND EVERY MODE HAS ALL OF THEM.** ESCAPE -- and only Escape -- is the cancel; the page behind is
// INERT while the card is up (no tab into a row, no press on a delete) and does not scroll under a finger or a
// wheel; the card is placed in the VISUAL viewport, so a phone's keyboard cannot cover it, and its body scrolls
// while its two controls stay put; and WHILE THE ACTION IS IN FLIGHT both controls are disabled and Escape does
// nothing, because a second press would write the same entry twice.
//
// **A PRESS OUTSIDE THE CARD DOES NOTHING -- IN EVERY MODE, A CONFIRM INCLUDED** (the owner, 2026-11-29). It used to be
// a second cancel, and on a phone that is a trap: the keyboard covers the lower half of the card, so the band of
// dimmed page around it is exactly where a thumb lands by accident, and the press threw away what had been typed -- he
// lost a value he was writing on `add a value` that way. NOTHING NEEDS IT: `cancel` is on the card, one press away and
// under the thumb, and Escape is the keyboard's own. So there is no condition here and no mode test to keep in step:
// the backdrop has NO pointer handler at all (dialogBuild), which is what tests/loombot_panel_test.ts and the browser
// rig (test/browser-test/settings_page_shots.ts, claims 14..16) both assert. That also settles the 2026-10-02 argument
// for good -- a card whose field is stored nowhere is no longer one accidental press from losing it.
//
// NO Z-INDEX ANYWHERE: the card is the LAST child of <body>, so document order paints it over #top, #app, #scrim,
// #panel and the settings page, and tests/web_test.ts keeps pinning the zero.
// **THE CARD'S STATE IS ONE OBJECT, AND `dialogSet` IS THE ONLY WAY IT CHANGES** (2026-12-05). It was five
// module-level variables, each assigned in its own place and each owing a `dialogPaint()` afterwards - so a
// press that changed one and forgot the paint left the screen describing a card that was no longer there.
//
// `shown` whether it is up; `kind` which mode (a string the caller chose: rename, pick, model, value,
// confirm - the card knows nothing about what the strings mean); `busy` whether its action is out; `run`
// the action; `back` what cancel puts back.
//
// NOTHING OUTSIDE THIS FILE MAY ASSIGN IT: `dialogSet` is the door, and it paints. A reader is a plain
// property read (`dlg.shown`), which is why the rest of the file still reads like it did.
var dlg = { shown: false, kind: null, busy: false, run: null, back: null };
/**
 * **AND THE CARD'S DOM IS THE SECOND OBJECT, WITH THE SAME RULE** (2026-12-05, card 4cd0). These were six
 * module-level variables beside `dlg`, each assigned wherever its bookkeeping happened:
 *
 *   els    what `dialogBuild` made - cover, card, title, body, the two controls - or null until the first card
 *   body   the node the card is holding NOW, and the map of where each borrowed body goes back to (the settings
 *          page serves its own fields, so the card BORROWS them rather than drawing a copy per mode)
 *   homes  that map: body node -> { parent, hidden }, recorded the first time a body is borrowed
 *   park   where a body with no home of its own waits while another caller has the card: OFF the document, so
 *          nothing of it is on screen and nothing of it is inside the inert page either
 *   view   the visualViewport the card is following, or null when it is not watching
 *   inert  the page's own children, made inert while the card is up, so closing can hand them back
 *
 * `dialogDom(patch)` is the one door, exactly as `dialogSet` is for `dlg` - but it does NOT paint: none of
 * these six is something the screen shows by itself, and a paint owed by a bookkeeping write would be a paint
 * nobody asked for. What the card LOOKS like is still `dialogSet`'s alone.
 */
var dialogDom = {
  els: null,
  body: null,
  homes: null,
  park: null,
  view: null,
  inert: null,
};

/** THE ONE DOOR TO THE CARD'S DOM BOOKKEEPING: a patch is merged, and nothing is painted (`dialogDom` says why). */
function dialogDomSet(patch) {
  for (var k in patch) {
    if (Object.prototype.hasOwnProperty.call(patch, k)) dialogDom[k] = patch[k];
  }
}

/** Where a body with no home of its own waits while another caller has the card. */
function dlgParkNode() {
  if (!dialogDom.park) dialogDomSet({ park: document.createElement("div") });
  return dialogDom.park;
}

/**
 * THE BUILDER: the cover, the scrim, the card, its title, its body and its TWO CONTROLS. Built once, on the
 * first dialog of the page's life, and never anywhere else in this tree.
 */
function dialogBuild() {
  if (dialogDom.els) return dialogDom.els;
  // THE SHAPE IS `client/card.js` `card()` - the same cover, card and two controls a page that is not the panel
  // draws - and everything below is the panel's own: what the two controls DO, the scroll guard, and the map that
  // remembers where each mode's content came from.
  var els = cardOf({
    onCancel: function () {
      dialogCancel();
    },
    onAct: function () {
      void dialogPress();
    },
  });
  var cover = els.cover;
  // **AND THE PAGE BEHIND DOES NOT SCROLL UNDER A FINGER OR A WHEEL.** Neither the cover nor the scrim is a
  // scroller, so a wheel over them CHAINS to whatever scrolls behind them; the card's own body is the one thing
  // allowed to move, and its overscroll-behavior stops the chain at its end. Nothing on the page is frozen and
  // nothing is repositioned, so nothing has to be restored when the card closes: the page is exactly where it was.
  cover.onwheel = dialogScrollGuard;
  cover.ontouchmove = dialogScrollGuard;
  document.body.appendChild(cover);
  dialogDomSet({ els: els, homes: new Map() });
  return dialogDom.els;
}
/** Whether a node is inside the card's body -- walked rather than by closest, because the test rigs' fake nodes
 *  have parentNode and no closest. */
function dlgInBody(node) {
  var stop = dialogDom.els && dialogDom.els.body;
  while (node && stop) {
    if (node === stop) return true;
    node = node.parentNode;
  }
  return false;
}

/** One wheel or touch move on the cover: the card's body may scroll, and nothing else may. */
function dialogScrollGuard(e) {
  if (!e) return;
  if (dlgInBody(e.target)) return;
  e.preventDefault();
}

/**
 * THE CARD IS PLACED IN WHAT THE PERSON CAN SEE, NOT IN THE LAYOUT VIEWPORT. A phone's keyboard shrinks
 * visualViewport and NOT the layout viewport, so a card placed by CSS alone keeps its bottom edge -- and both of
 * its controls -- behind the keyboard; that is the whole bug this replaces.
 *
 * THE COVER IS PLACED IN THE VISIBLE BAND, in pixels from the LAYOUT viewport's own edges. A top written once goes
 * stale the moment the document scrolls (measured on the sheet this replaces: 4px of document scroll left the
 * card hanging 4px below the screen for the rest of the session), while a BOTTOM is relative, so every event
 * recomputes both and there is nothing to go stale. The card is centred in that band by the stylesheet's own
 * align-items:center, and its max-height:100% is 100% of the band, so the body is what gives way.
 *
 * A browser without visualViewport gets the stylesheet's own top:0;bottom:0, which is the layout viewport -- the
 * best a page can know, and the same card.
 */
function dialogFit() {
  var els = dialogDom.els;
  if (!els) return;
  // NO LAYOUT AT ALL in the test rigs' fake nodes, which is the one thing this function cannot work around: the
  // card is then placed by the stylesheet alone, exactly as it is on a browser without visualViewport.
  if (!els.cover.style) return;
  var vv = typeof visualViewport === "undefined" ? null : visualViewport;
  if (!vv || typeof vv.height !== "number") {
    els.cover.style.top = "";
    els.cover.style.bottom = "";
    els.cover.style.height = "";
    if (els.card && els.card.style) els.card.style.maxHeight = "";
    return;
  }
  var layout = typeof innerHeight === "number" ? innerHeight : vv.offsetTop + vv.height;
  els.cover.style.top = Math.round(vv.offsetTop) + "px";
  els.cover.style.bottom = Math.round(layout - (vv.offsetTop + vv.height)) + "px";
  // THE HEIGHT IS THE VISIBLE AREA ITSELF, and it is what makes the card's `max-height: 100%` mean anything: with
  // `auto` the cover is sized by its content, so the card is never forced to shrink and its actions are drawn past
  // the border (measured 2026-12-18: acts bottom 706, card bottom 614).
  els.cover.style.height = Math.round(vv.height) + "px";
  // AND THE CARD IS AT MOST THE VISIBLE AREA MINUS THE COVER'S OWN PADDING - A CAP, NOT A HEIGHT (the owner,
  // 2026-12-19: short dialogs keep their natural height). A tall card is held to the band, so its body gives way and
  // scrolls and the action row stays inside the border (the 2026-12-18 bug); a short one - a rename, a one-sentence
  // confirm - is as tall as what it holds, and the cover's align-items:center centres it. SETTING the height drew a
  // one-sentence confirm as an 820px card on an 844px phone.
  var card = els.card;
  if (card && card.style) {
    // THE COVER'S OWN PADDING, read from the stylesheet rather than assumed: `--sp-3` on both sides.
    var pad = 2 * (parseFloat(getComputedStyle(els.cover).paddingTop || "0") || 0);
    card.style.height = "";
    card.style.maxHeight = Math.max(0, Math.round(vv.height) - pad) + "px";
  }
}

/** FOLLOW THE VISIBLE AREA while the card is up: a keyboard opening, closing, or the page being scrolled behind it
 *  all arrive as this viewport's own events. */
function dialogWatch() {
  var vv = typeof visualViewport === "undefined" ? null : visualViewport;
  if (!vv || dialogDom.view || typeof vv.addEventListener !== "function") return;
  dialogDomSet({ view: vv });
  vv.addEventListener("resize", dialogFit);
  vv.addEventListener("scroll", dialogFit);
}
function dialogUnwatch() {
  var view = dialogDom.view;
  if (!view) return;
  if (typeof view.removeEventListener === "function") {
    view.removeEventListener("resize", dialogFit);
    view.removeEventListener("scroll", dialogFit);
  }
  dialogDomSet({ view: null });
}

/**
 * THE PAGE BEHIND IS INERT WHILE THE CARD IS UP. inert is the platform's own, so a tab cannot reach a row and a
 * press cannot land on a delete: the card is modal because the page is not listening, not because a scrim is in
 * front of it. WHICH ELEMENTS is found rather than listed -- every child of <body> but the card's own cover -- so
 * a page that grows a new top-level view does not have to be remembered here.
 *
 * AND THE SETTINGS PAGE'S OWN SCROLL BOX STOPS, for the scrolls a wheel guard cannot see (a keyboard's PageDown, a
 * scrollbar drag on a desktop). It is overflow and not a position or a padding, so the page's own scroll offset is
 * untouched and closing it hands the page back exactly where it was.
 */
function dialogLock(on) {
  if (on) {
    if (dialogDom.inert) return;
    var kids = document.body.children || [];
    var locked = [];
    for (var i = 0; i < kids.length; i++) {
      var kid = kids[i];
      if (!kid || kid === (dialogDom.els && dialogDom.els.cover)) continue;
      locked.push(kid);
      kid.inert = true;
    }
    dialogDomSet({ inert: locked });
    document.body.setAttribute("data-dialog", "on");
    return;
  }
  var held = dialogDom.inert;
  if (held) {
    for (var j = 0; j < held.length; j++) held[j].inert = false;
    dialogDomSet({ inert: null });
  }
  // AN EMPTY VALUE AND NOT removeAttribute: the attribute is the page's switch, and the rigs' fake body answers
  // setAttribute and has no removeAttribute at all.
  document.body.setAttribute("data-dialog", "");
}

/**
 * WHAT THE CARD HOLDS. The caller hands a NODE -- never a string, so nothing here parses markup, and a name with a
 * "<" in it can never become an element -- and the node the last open was holding goes back where it came from.
 */
function dialogBody(node) {
  var els = dialogBuild();
  var held = dialogDom.body;
  if (!node || held === node) return;
  if (held) {
    var home = dialogDom.homes.get(held);
    if (home) {
      home.parent.appendChild(held);
      held.hidden = home.hidden;
    } else {
      dlgParkNode().appendChild(held);
    }
  }
  if (!dialogDom.homes.has(node)) {
    dialogDom.homes.set(node, {
      parent: node.parentNode || dlgParkNode(),
      hidden: node.hidden === true,
    });
  }
  els.body.appendChild(node);
  // THE PAGE SERVES ITS OWN FIELDS HIDDEN, so they take no room on the page; in the card they are the body, and
  // the caller shows the one field group its mode wants.
  node.hidden = false;
  dialogDomSet({ body: node });
}

/**
 * **THE ONE DOOR TO THE CARD'S STATE** (2026-12-05): patch it, and the card is painted to match before this
 * function returns. Every mode goes through here, so "changed the state and forgot to paint" is no longer a
 * mistake anyone can make - which is what the five separate variables allowed, and what a `confirm()` left
 * behind when the other four destructive presses moved into the card.
 *
 * A PATCH IS MERGED, NOT REPLACED: a caller that only flips `busy` says `{ busy: true }` and nothing else
 * moves, so a mode cannot be lost by a press that only meant to lock the controls.
 */
function dialogSet(patch) {
  var k;
  for (k in patch) {
    if (Object.prototype.hasOwnProperty.call(patch, k)) dlg[k] = patch[k];
  }
  dialogPaint();
}

/** The card's state, in one place: whether it is on screen, which mode it is in, and whether its controls take a
 *  press. data-kind is what the rigs read to say WHICH card they are looking at. Called by `dialogSet` and by
 *  nothing else - a paint without a state change is not a thing this page does. */
function dialogPaint() {
  var els = dialogBuild();
  els.cover.hidden = !dlg.shown;
  els.card.setAttribute("data-kind", dlg.shown ? String(dlg.kind) : "");
  els.no.disabled = dlg.busy;
  els.go.disabled = dlg.busy;
}

/** The first field a person could type in, or none: a hidden group's inputs are not it. */
function dlgFirstField(node) {
  if (!node || node.hidden === true) return null;
  var tag = node.tagName ? String(node.tagName).toUpperCase() : "";
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return node;
  var kids = node.children || [];
  for (var i = 0; i < kids.length; i++) {
    var found = dlgFirstField(kids[i]);
    if (found) return found;
  }
  return null;
}

/**
 * PUT THE CARET WHERE THE PERSON IS ABOUT TO TYPE, or -- for a confirm, which has no field -- on the way OUT
 * rather than the way through: a key pressed on a card that has just appeared must not be the destructive press it
 * is warning about. Found rather than passed, so no caller has to name its own first field.
 */
function dialogFocus() {
  var els = dialogDom.els;
  if (!els) return;
  var target = dlgFirstField(els.body) || els.no;
  if (target && target.focus) target.focus();
}

/**
 * OPEN THE CARD. These six things are the whole of what varies between one dialog and another, and the body is a
 * NODE the caller owns: a title, a body, the action's word, whether that action destroys something, what it does,
 * and what cancel puts back.
 */
function dialogOpen(o) {
  var els = dialogBuild();
  // **FILL IT, THEN PAINT IT** (2026-12-05, card 4cd0): `dialogSet` paints, so a `dialogSet` first left the paint
  // running against the PREVIOUS mode's title, word and class - the card was drawn as the card it was about to
  // stop being, and only the second paint (there was one) put it right. Everything that is WRITTEN goes first and
  // the one door that paints goes last, which is the rule `dialogSet` exists to make true.
  els.title.textContent = o.title || "";
  els.go.textContent = o.label || "save";
  els.go.className = o.danger === true ? "commit danger" : "commit";
  if (o.body) dialogBody(o.body);
  dialogLock(true);
  dialogWatch();
  dialogSet({
    kind: o.kind || null,
    shown: true,
    busy: false,
    run: o.run || null,
    back: o.cancel || null,
  });
  dialogFit();
  dialogFocus();
}

/** SHUT IT, whichever way, and give the page back: the controls, the page's inertness, the viewport listener, and
 *  the settings page's own field groups (a no-op on a page that has none). */
function dialogClose() {
  if (!dlg.shown) return;
  dialogSet({ shown: false, kind: null, busy: false, run: null, back: null });
  dialogUnwatch();
  dialogFields(null);
  dialogLock(false);
}

/** Whether the card is up -- and, given a mode, whether it is up in that one. */
function dialogIs(kind) {
  if (!dlg.shown) return false;
  return kind === undefined || dlg.kind === kind;
}

/** The way out that is not a press on a control -- Escape -- and that is what it is: a cancel. Nothing is sent, and it
 *  does nothing at all while the action is in flight. A press on the backdrop never arrives here: it arrives nowhere
 *  (dialogBuild wires no handler), because on a phone it is the press a thumb makes by accident. */
function dialogCancel() {
  if (!dlg.shown || dlg.busy) return;
  var back = dlg.back;
  dialogClose();
  if (back) back();
}

/** THE PRESS: the mode's action, once, with the card locked until it answers. The caller closes the card when its
 *  own write succeeded, so a refusal keeps it up with the server's sentence in it. */
function dialogPress() {
  if (!dlg.shown || dlg.busy || !dlg.run) return null;

  dialogSet({ busy: true });
  var done = null;
  try {
    done = dlg.run();
  } catch (e) {
    dialogSet({ busy: false });
    throw e;
  }
  var settle = function () {
    dialogSet({ busy: false });
  };
  if (done && done.then) done.then(settle, settle);
  else settle();
  return done;
}

/**
 * WHICH OF THE SETTINGS PAGE'S OWN FIELDS A MODE SHOWS. The page serves them as one hidden container
 * (#dialogfields, shared/settings_view.ts) and the card borrows it, so this is the page's half of "one card,
 * several modes" -- and it is the only page-specific thing left in this file about the card, because it is about
 * FIELDS and not about the card.
 */
function dialogFields(kind) {
  var set = document.getElementById("dialogfields");
  if (!set) return null;
  provShow("provform", kind === "model");
  provShow("piiadd", kind === "value");
  provShow("dialogloss", kind === "confirm");
  var go = document.getElementById("piiaddgo");
  if (go) go.setAttribute("aria-expanded", kind === "value" ? "true" : "false");
  return set;
}

/**
 * ONE DESTRUCTIVE PRESS, ASKED IN THE CARD. The title is the action and its subject, one sentence says what is
 * lost, and the action is the page's one box in the danger ink. act returns a promise; nothing closes the card but
 * that promise's own success, so a refusal keeps it open with the server's sentence in it.
 */
function dialogConfirm(o) {
  // THE SENTENCE GOES IN BEFORE THE CARD IS OPENED, because `dialogOpen` paints: writing it afterwards left the
  // card's first frame without the one line a confirm has (2026-12-05, card 4cd0 - the same order bug as its
  // title and its word).
  dialogFields("confirm");
  dialogLoss(o.loss);
  dialogOpen({
    kind: "confirm",
    title: o.title,
    body: document.getElementById("dialogfields"),
    label: o.label || "delete",
    danger: true,
    run: o.act,
    cancel: o.back || null,
  });
}

/** One sentence for the confirm mode: what is lost, in the words of the thing it is lost from. */
function dialogLoss(text) {
  var el = document.getElementById("dialogloss");
  if (!el) return;
  el.textContent = text || "";
  el.hidden = !text;
}

// AND THE PAGE'S OWN FIELDS REST HIDDEN, drawn once at load so what the script believes and what the served bytes
// say cannot drift: every mode's field group is hidden, and NO CARD IS BUILT -- a page that never opens one does
// not carry a dialog in its DOM at all (dialogBuild is lazy, and stays lazy). A page with no #dialogfields (the
// drawer's own) makes this a no-op.
dialogFields(null);

/** The card's refusal line, for the modes that do not carry one of their own (#provcheck). */
function dialogSaid(text, bad) {
  var el = document.getElementById("piiformsaid");
  if (!el) return;
  el.textContent = text || "";
  el.hidden = !text;
  el.className = bad === false ? "provnote" : "provnote bad";
}

// THE LAST ANSWER, so a press that needs a redraw has something to draw from.
// THE CHOSEN PROTOCOL, held out here because the buttons are REBUILT on every draw (as the rows are) and a
// press has to survive the redraw that follows it. It IS what a save writes: there is no second vocabulary.
// THE ENTRY THIS FORM WRITES TO, or null for a NEW one. A save addresses a NAME, and this is held here for
// the same reason settingsState.provProtocol is - the form is rebuilt on every answer, and a pick has to survive that.
// WHETHER THE FORM IS UP. It is drawn rather than dialogued, and it is CLOSED ON ARRIVAL (Xiaohu,
// 2026-10-05): the settings page leads with the list of configured models, and the form is opened by a VERB -
// 'add model', or a row's own 'edit' - and closed by a save, by cancel (or Esc), or by deleting the entry it
// addresses. The one state that opens it by itself is a machine with nothing configured, where a closed form
// would be a dead end (see provApplyView). A form that is OPEN is somebody's draft, which is what stops a
// draw from refilling it.
// **AND WHETHER A PERSON HAS ALREADY PUT THE CARD AWAY** (2026-11-27), which is the one state the old inline form
// did not need: a machine with nothing configured opens the card by itself, and without this flag the cancel that
// closed it would be undone by the next draw - a dialog that cannot be shut on the one page that has nothing
// else to show. Cleared by 'add a model' and by every opening from a row.
// **WHICH EDITOR OPENING THIS IS, AS ONE NUMBER** (card t20261021-011947-f271). A verification is a fact
// about ONE entry's credentials, and it must die with the editor that asked for it - so every OPEN, every
// CLOSE and every PRESS bumps this, and an answer whose number has moved on is DROPPED rather than drawn
// (provVerify). It is the whole of the per-editor state: the answer itself is drawn into #provcheck, which
// is INSIDE the form and therefore goes when the form does (shared/settings_view.ts says the same thing
// beside the element). Two presses in one opening are told apart by the same number, so a slow first one
// cannot overwrite the answer to a second.
// **THE ENTRY THE LAST SAVE WROTE**, so the list can mark it on the ONE draw that follows: an editor that
// closes and leaves the page looking exactly as it did before is the thing a person cannot tell from a save
// that never happened. Cleared by the next draw (drawProvider), so the mark is a reply and not a status.

/** A field's value, or '' when the page has no such element (the rigs build partial DOMs). */
function provValue(id) {
  var el = document.getElementById(id);
  return el && typeof el.value === "string" ? el.value : "";
}
function provSet(id, value) {
  var el = document.getElementById(id);
  if (el) el.value = value || "";
}
function provShow(id, shown) {
  var el = document.getElementById(id);
  if (el) el.hidden = !shown;
}
/** One line of this section's own words. An empty text hides the line rather than leaving a gap. */
function provNote(id, text, bad) {
  var el = document.getElementById(id);
  if (!el) return;
  el.textContent = text || "";
  el.className = "provnote" + (bad ? " bad" : "");
  el.hidden = !text;
}
/**
 * **THE FORM'S OWN LINE, EMPTIED - AND DETACHED FROM WHOEVER WAS WRITING IT.** Called whenever an editor
 * OPENS (add, edit), whenever one CLOSES (cancel, a save that landed, deleting the entry it addresses), and
 * by provVerify as the press itself. The bump is the whole mechanism: every answer still in flight now
 * carries a number that is no longer the current one, so it cannot be drawn into an editor it was never
 * asked from.
 */
function provCheckReset() {
  settingsSet({ provCheckTick: settingsState.provCheckTick + 1 });
  provNote("provcheck", "", false);
}
/**
 * WHETHER THIS PAGE IS THE SETTINGS PAGE, which is the one thing the first-run navigation must know: a
 * person who deletes their last entry while standing on /settings must not be sent to /settings.
 *
 * IT IS READ FROM THE ADDRESS and not from a flag, because the address is the fact: any page can carry a
 * link here, and /settings/models is the same place.
 */
function provOnSettings() {
  var path = typeof location !== "undefined" && location && location.pathname
    ? location.pathname
    : "";
  // THE PAGE'S OWN PATH, not the address: under the edge's `/server/<id>` prefix a settings page is at
  // `/server/<id>/settings...` and a test against the address alone says "not settings" for every one of
  // them -- which sends a person who deletes their last entry while standing on /settings straight back
  // to /settings (pagePath, above).
  return pagePath(path).indexOf(SETTINGS_PATH) === 0;
}
/** WHETHER THERE IS ANYTHING TO LIST: the entries the answer carries, which is what the list is drawn from. */
function provListable() {
  return !!(settingsState.provState && settingsState.provState.saved &&
    settingsState.provState.saved.length);
}
/**
 * THE ENTRY NAME IN A SPEC: `NAME:MODEL[@URL]` -> NAME, and the same rule as `registry.modelLabel` (the name
 * is what a person reads and what a candidate IS; the model and the endpoint are what the settings page shows
 * per row). The FIRST colon, because the URL after `@` carries one too. Empty stays empty.
 *
 * ONE PLACE IN THIS FILE, because two readers now cut a spec: the settings list's 'default' row and the model
 * dialog's machine-default candidate, and two spellings of 'the name in a spec' is how they come to disagree.
 */
function specEntryName(spec) {
  if (!spec) return "";
  var at = spec.indexOf(":");
  return at === -1 ? spec : spec.slice(0, at);
}
/** The NAME of the entry a new session would run on - the row the list marks 'default' - or null. */
function provRunningName() {
  var spec = settingsState.provState && settingsState.provState.running
    ? settingsState.provState.running.spec
    : null;
  return spec ? specEntryName(spec) : null;
}
/**
 * WHICH HALF OF THE MODEL SECTION IS UP, from one flag and the answer.
 *
 * THE LIST STAYS VISIBLE WHILE THE FORM IS OPEN, deliberately: the names already taken are the one thing a
 * person adding a second model needs to read, and a row's own verbs stay reachable while a form is up.
 *
 * SAVE AND VERIFY BOTH GO WITH THE FORM, because both are the FORM's own verbs: a save writes what the
 * boxes say, and a check asks whether the boxes' answer (they travel as a save's do), so neither means
 * anything with the form closed. It used to say verify stays either way - it asked whether what RUNS
 * answered - and 2026-10-16 made that untrue by making the check follow the form (provider_api.ts).
 */
function provApplyView() {
  var listable = provListable();
  // **THE EMPTY CASE IS THE ONE THAT OPENS BY ITSELF, AND THIS IS WHY** (Xiaohu, 2026-10-05: 'with NO model
  // configured the form is OPEN on arrival, because otherwise the page is a dead end'): a machine with no
  // entry saved and nothing resolving has no list to go back to, so a form that only ever opened on a press
  // would leave the page with nothing on it that adds a model. Every other state arrives at the list, which
  // is the thing that says what is configured - and the FORM is opened there by a verb: 'add model', or a
  // row's own 'edit'.
  // **AND IT IS THE SHEET NOW** (2026-11-27): the form is a DIALOG over the page rather than a column inside the
  // model block, so 'the form is up' and 'the card is up in the model mode' are one fact - which is why this is
  // the only place that opens it, and why the fields are shown by `dialogFields` and the two controls painted by
  // `dialogPaint`.
  // `settingsState.provEmptyDismissed` is what stops a dismissed empty machine re-opening the card on the next draw: a person
  // who cancelled it has the `add a model` row to press, and a page that re-opened the dialog they just closed
  // is a dialog that will not stay shut.
  var form = settingsState.provFormOpen ||
    (settingsState.provState !== null && !listable && !settingsState.provEmptyDismissed);
  // **AND THE AUTOMATIC OPEN IS THE PAGE'S, NOT THE DOCUMENT'S** (2026-11-27): the sheet is a body-level element
  // now, so a machine with nothing configured would otherwise have a dialog thrown over the SESSION view on every
  // load - a page nobody asked for, which is the thing the owner struck out when the first sheet was deleted. A
  // PRESS opens the card wherever the page is (a press can only come from the page, and a rig that drives these
  // verbs has no page to show); the empty machine's card comes up when the settings page does, and its own
  // `add a model` row brings it back after a cancel. `settingsState.provState` is required too: before the first answer there is
  // no 'nothing is configured' to know.
  var pageEl = document.getElementById("settingspage");
  if (form && (settingsState.provFormOpen || (pageEl && pageEl.hidden === false))) {
    if (!dialogIs("model")) {
      dialogOpen({
        kind: "model",
        title: settingsState.provName === null ? "add a model" : "edit " + settingsState.provName,
        body: dialogFields("model"),
        label: "save",
        run: provSave,
        cancel: provCancel,
      });
    }
  } else if (dialogIs("model")) {
    dialogClose();
  }
  // AND A CLOSED FORM CANNOT LEAVE ITS MENU UP: the menu is inside the form, so it is hidden with it - but
  // its own state is an attribute, and a menu left 'expanded' would be open over the box the moment the form
  // came back (provMenuClose also puts the highlight back to 'nothing', which is where an opening starts).
  if (!form) provMenuClose();
}
/**
 * WHICH FIELDS THE PERSON HAS TYPED IN SINCE THIS FORM WAS FILLED IN. Those are the only ones a PROTOCOL
 * change may clear: the model id, the endpoint and the variable name belong to one protocol or one service,
 * and carrying them into another is the failure the whole form exists to prevent - while wiping something
 * somebody typed is a different thing entirely.
 *
 * THE KEY IS NOT ONE OF THEM EITHER: a press clears the model, the endpoint and the variable NAME together,
 * because all three belong to one protocol or one service. There is no key VALUE for a press to touch any more
 * (2026-10-05): the file holds a variable name and nothing else.
 */
var PROV_PROTOCOL_FIELDS = ["provmodel", "provurl", "provenv"];
/**
 * WHAT THE MODEL BOX SAYS WHEN IT IS EMPTY, per protocol - a HINT, never a value. A model id typed for one
 * provider means nothing to another, which is why a protocol change CLEARS this field rather than carrying it.
 */
var PROV_MODEL_HINT = {
  scripted: "the path to the script this protocol runs",
  bedrock: "the model or inference-profile id to call",
  // THE MODEL STAYS A TEXT FIELD FOR THIS ONE TOO (2026-11-06): `chatgpt:MODEL` is what the factory is
  // handed, and the id is whatever Codex CLI itself runs - so the box says which model that is instead of
  // offering a list this page would have to keep in step with somebody else's release notes.
  chatgpt: "the model id Codex CLI runs, e.g. gpt-5.1-codex",
};
/** THE WINDOW'S DEFAULT AS THE SERVER STATED IT, or '' when the answer did not carry one (a rig, an older
 * loombot) - a case the page answers in WORDS rather than by inventing a number. Inventing one is the failure
 * mode this whole state field exists to prevent: the form would show a figure the session does not use. */
function provWindowDefault() {
  var d = settingsState.provState && settingsState.provState.defaults
    ? settingsState.provState.defaults.maxContext
    : null;
  return d ? String(d) : "";
}
/** WHAT A PROTOCOL OWNS: the endpoint its adapter calls when the entry names none, and the variable it
 * reads a key from when the entry names none. Both come from the server, which takes them from the adapter -
 * so the page holds no table of its own and a protocol cannot mean two things in two places. */
function provProtocolInfo(protocol) {
  var all = settingsState.provState && settingsState.provState.protocolDefaults
    ? settingsState.provState.protocolDefaults
    : {};
  return all[protocol] || {};
}
/** THE SERVICES THE SERVER OFFERS FOR ONE PROTOCOL, as data: a label, an endpoint and the NAME of the key
 * variable that goes with it. The page holds no table of its own - the answer it was served IS the table -
 * and an empty list is what a protocol with no service of its own travels as (bedrock, scripted). */
function provProtocolServices(protocol) {
  var all = settingsState.provState && settingsState.provState.services
    ? settingsState.provState.services
    : {};
  return all[protocol] || [];
}
/**
 * **THE SUGGESTIONS ARE OUR OWN MENU NOW**, and the whole reason is geometry: the native
 * datalist popup is drawn by the OS and NO CSS reaches it in any browser, so its width and its place were
 * never ours to correct - and his screenshot showed it covering the keyEntry field beside the box. What it did
 * well is kept: the same table from the served answer (settingsState.provState.services<protocol>), one row per service, and
 * a row is a LABEL plus THE KEY VARIABLE NAME it brings. WHAT IT NEVER DID IS ALSO KEPT - it SUGGESTS and
 * never restricts, so a typed endpoint that matches nothing is still what gets saved, and nothing here
 * validates the box.
 *
 * A PROTOCOL PRESS REBUILDS IT AND CLOSES IT: the endpoints belong to the protocol, so a menu left open under
 * a box the press has just emptied would be offering the protocol we are no longer on.
 */
function provDrawServices(protocol) {
  settingsSet({ provServices: provProtocolServices(protocol) });
  provMenuClose();
  provMenuDraw();
}
/** THE SERVICES OF THE PROTOCOL IN FORCE, as data: the menu draws from this and never asks again. */
/** WHICH ROW OF THE MENU IS HIGHLIGHTED, as an index into what is DRAWN; -1 is 'nothing highlighted', which
 *  is where every opening starts - the box's own text is what a person typed, and highlighting a suggestion
 *  they did not ask for is how a menu overwrites a value by accident. */
/** WHAT THE MENU OFFERS FOR WHAT IS TYPED: every service whose endpoint or whose row text mentions it. An
 *  empty box offers all of them, which is what a person who has just opened the form needs to see. */
function provMenuMatch(typed) {
  var t = (typed || "").toLowerCase();
  var out = [];
  for (var i = 0; i < settingsState.provServices.length; i++) {
    var s = settingsState.provServices[i];
    var text = s.label + " — key " + s.keyEntry;
    if (!t || s.baseUrl.toLowerCase().indexOf(t) >= 0 || text.toLowerCase().indexOf(t) >= 0) {
      out.push(s);
    }
  }
  return out;
}
/** **THE MENU, REBUILT**: one row per suggestion left after the filter, each row saying the label and the key
 *  variable, and each row carrying its endpoint as data-endpoint - the value a pick writes into the box. */
function provMenuDraw() {
  var menu = document.getElementById("provservicemenu");
  if (!menu) return;
  menu.textContent = "";
  var rows = provMenuMatch(provValue("provurl"));
  for (var i = 0; i < rows.length; i++) {
    var s = rows[i];
    var row = document.createElement("div");
    row.className = "provserviceopt";
    row.setAttribute("role", "option");
    row.setAttribute("aria-selected", "false");
    row.setAttribute("data-endpoint", s.baseUrl);
    row.textContent = s.label + " — key " + s.keyEntry;
    row.title = s.baseUrl;
    // THE CARET STAYS IN THE BOX: a press that moved focus to the row would take the keyboard with it, and
    // this list exists to finish what somebody is typing in the INPUT.
    row.onmousedown = function (e) {
      e.preventDefault();
    };
    row.onclick = provServiceClicked(s.baseUrl);
    menu.appendChild(row);
  }
  if (settingsState.provMenuAt >= rows.length) settingsSet({ provMenuAt: rows.length - 1 });
  provMenuMark();
}
/** ONE ROW'S PRESS, bound to the endpoint it carries. A function of its own because a var loop would hand
 *  every row the LAST service. */
function provServiceClicked(endpoint) {
  return function () {
    provServicePick(endpoint);
  };
}
/**
 * **PICKING A SUGGESTION IS ONE ANSWER, NOT TWO**: the endpoint into the box, and the key variable that goes
 * with it (provServiceChosen) - the coupling this whole menu exists to make one press. The menu closes and
 * the caret goes back into the box, so a person who picked an endpoint can carry on typing immediately.
 */
function provServicePick(endpoint) {
  provSet("provurl", endpoint);
  provServiceChosen();
  provMenuClose();
  var box = document.getElementById("provurl");
  if (box && box.focus) box.focus();
}
/** WHETHER THE MENU IS UP: one attribute on the menu plus the input's aria-expanded, and no second flag. */
function provMenuShown() {
  var menu = document.getElementById("provservicemenu");
  return !!menu && !menu.hidden;
}
function provMenuShow(shown) {
  var menu = document.getElementById("provservicemenu");
  var box = document.getElementById("provurl");
  if (menu) menu.hidden = !shown;
  if (box) box.setAttribute("aria-expanded", shown ? "true" : "false");
}
/** OPEN IT FOR WHAT IS TYPED, and not at all when nothing is left to offer: an empty box over a field is a
 *  control that appears to do nothing. */
function provMenuOpen() {
  settingsSet({ provMenuAt: -1 });
  provMenuDraw();
  var menu = document.getElementById("provservicemenu");
  provMenuShow(!!menu && menu.children.length > 0);
}
/** CLOSE IT: the whole of closing is the attribute and the input's aria-expanded, and the highlight is put
 *  back to 'nothing', which is where the next opening starts. */
function provMenuClose() {
  settingsSet({ provMenuAt: -1 });
  provMenuShow(false);
}
/** THE HIGHLIGHT: aria-selected on the row the arrows are on and on nothing else - the ONLY thing that says
 *  which row Enter would take, so it is written as an attribute rather than as a colour alone. */
function provMenuMark() {
  var menu = document.getElementById("provservicemenu");
  if (!menu) return;
  for (var i = 0; i < menu.children.length; i++) {
    menu.children[i].setAttribute(
      "aria-selected",
      i === settingsState.provMenuAt ? "true" : "false",
    );
  }
  if (settingsState.provMenuAt >= 0 && menu.children[settingsState.provMenuAt].scrollIntoView) {
    menu.children[settingsState.provMenuAt].scrollIntoView({ block: "nearest" });
  }
}
/** UP/DOWN: from 'nothing highlighted' the first press takes the first row (or the last, going up), and from
 *  a row it WRAPS - a list of five endpoints is not worth a dead key at either end. */
function provMenuMove(step) {
  var n = provMenuRows().length;
  if (!n) return;
  settingsSet({
    provMenuAt: settingsState.provMenuAt < 0
      ? (step > 0 ? 0 : n - 1)
      : (settingsState.provMenuAt + step + n) % n,
  });
  provMenuMark();
}
function provMenuRows() {
  var menu = document.getElementById("provservicemenu");
  return menu ? menu.children : [];
}
/** THE MENU'S OWN ROW UNDER THE CARET'S ROW, or null. */
function provMenuRowAt() {
  var rows = provMenuRows();
  return settingsState.provMenuAt >= 0 && settingsState.provMenuAt < rows.length
    ? rows[settingsState.provMenuAt]
    : null;
}
/**
 * THE ENDPOINT BOX'S OWN KEYBOARD: Down/Up open the menu and walk it, Enter takes the highlighted row.
 * **ENTER ONLY EVER TAKES A HIGHLIGHTED ROW** - never the first one - because a suggestion is not a
 * restriction: an endpoint somebody typed and did not highlight is the one they meant, and a key that quietly
 * replaced it would be the very thing the box refuses to be.
 *
 * **ESCAPE IS NOT HANDLED HERE ANY MORE** (2026-10-09): this menu is a LAYER on the one escape stack at the
 * end of this file, ranked above the form it sits in, and a handler on this input was a SECOND answer to one
 * press - it had to stopPropagation to keep the document's listeners out, which is the shape the stack
 * replaces. Nothing about what Escape DOES here changed: it closes this menu rather than the form behind it.
 */
function provUrlKey(e) {
  var key = e.key;
  if (key === "ArrowDown" || key === "ArrowUp") {
    if (!provMenuShown()) provMenuOpen();
    provMenuMove(key === "ArrowDown" ? 1 : -1);
    e.preventDefault();
    return;
  }
  if (key === "Enter") {
    var row = provMenuShown() ? provMenuRowAt() : null;
    if (row) {
      provServicePick(row.getAttribute("data-endpoint"));
      e.preventDefault();
    }
    return;
  }
}
/**
 * **THE KEY ROW**: A PICKER OVER THE PII LIST, PLUS THE TWO BOXES THAT ADD ONE.
 *
 * A provider key is a pii ENTRY now - its value lives in ~/.loom/pii.json (0600) and the config holds only
 * the name - so this row no longer asks for a variable NAME to export in a shell. The select lists the names
 * this machine has, and its LAST option,
 * PROV_KEY_NEW, is 'add new…': that shows the name box (prefilled with the protocol's own default name) and
 * the value box. Picking an existing name offers the value box too, where EMPTY MEANS KEEP and a typed value
 * REPLACES the stored one. The state lines beside the controls say what a save would do, in this page's words.
 */
var PROV_KEY_NEW = "__new__";
/** The machine's pii entries as the server projected them: a name and the shapes of its value. */
function provPiiList() {
  var st = settingsState.provState;
  return st && st.pii ? st.pii : [];
}
/** The shapes of one registered value, or null when the list does not hold that name. */
function provPiiShapes(name) {
  var list = provPiiList();
  for (var i = 0; i < list.length; i++) {
    if (list[i].name === name) return list[i].shapes || [];
  }
  return null;
}
/** REBUILD THE OPTIONS AND SELECT ONE. A name the list does not hold is kept as a 'not set' option, so an
 * entry naming a key this machine does not have still shows the name it names rather than jumping to
 * another one the moment the form opens. */
function provDrawKeyOptions(chosen) {
  var sel = document.getElementById("provenv");
  if (!sel) return;
  sel.textContent = "";
  var list = provPiiList();
  var held = false;
  for (var i = 0; i < list.length; i++) {
    var opt = document.createElement("option");
    opt.value = list[i].name;
    opt.textContent = list[i].name;
    if (list[i].name === chosen) held = true;
    sel.appendChild(opt);
  }
  if (chosen && chosen !== PROV_KEY_NEW && !held) {
    var absent = document.createElement("option");
    absent.value = chosen;
    absent.textContent = chosen + " — not in ~/.loom/pii.json";
    sel.appendChild(absent);
    held = true;
  }
  var add = document.createElement("option");
  add.value = PROV_KEY_NEW;
  add.textContent = "add new…";
  sel.appendChild(add);
  sel.value = chosen && (held || chosen === PROV_KEY_NEW) ? chosen : PROV_KEY_NEW;
}
/** POINT THE ROW AT A NAME: the option for it when this machine has it, and 'add new…' with the name box
 * filled when it does not (that is what choosing a service does - the protocol default is NAMED, not
 * invented). */
function provKeyPointAt(name) {
  var has = !!name && provPiiShapes(name) !== null;
  provDrawKeyOptions(has ? name : PROV_KEY_NEW);
  provSet("provkeyname", has ? "" : (name || ""));
  provKeyMode();
}
/** THE PROTOCOL'S OWN DEFAULT NAME, pointed at: a service or a protocol press fills the row with it. */
function provKeyDefault(protocol) {
  var info = provProtocolInfo(protocol);
  provKeyPointAt(info && info.keyEntry ? info.keyEntry : "");
}
/** WHAT THE BOXES SAY RIGHT NOW: the name a save would store the key under, and the value typed in. */
function provKeyPicked() {
  var pick = provValue("provenv");
  var isNew = pick === PROV_KEY_NEW || pick === "";
  var name = isNew ? provValue("provkeyname").trim() : pick;
  return { pick: pick, isNew: isNew, name: name, value: provValue("provkeyvalue").trim() };
}
/**
 * WHAT A SAVE (OR A VERIFY) SENDS FOR THE KEY ROW: the name, and the value when one was typed.
 *
 * **AN UNTOUCHED ROW SENDS WHAT THE ENTRY ALREADY SAID** - its own `keyEntry`, or nothing at all when it named
 * none. That is the difference between a DEFAULT and a CHOICE: the picker shows the protocol's default name
 * for an entry that pins none, and a save that sent it would write a name into the file nobody chose - a save
 * of an unchanged entry must put the entry back exactly as it was. Choosing a service (`provServiceChosen`)
 * marks the row touched on purpose, because that press IS a choice.
 */
function provKeyForSave() {
  if (settingsState.provTouched && settingsState.provTouched.provenv === true) {
    var picked = provKeyPicked();
    return { name: picked.name, value: picked.value, isNew: picked.isNew, touched: true };
  }
  return {
    name: settingsState.provKeyWas || "",
    value: "",
    isNew: false,
    touched: false,
  };
}
/** THE NAME BOX BELONGS TO 'add new…' ONLY, the value box says what an empty one means, and the line under
 * them says whether the picked name has a value in the pii list. */
function provKeyMode() {
  var picked = provKeyPicked();
  provShow("provkeyname", picked.isNew);
  var value = document.getElementById("provkeyvalue");
  if (value) {
    value.placeholder = picked.isNew
      ? "the key itself: stored in ~/.loom/pii.json (0600), never in the config file"
      : "leave empty to keep the stored key; paste a new one to replace it";
  }
  var shapes = picked.name ? provPiiShapes(picked.name) : null;
  if (!picked.name) {
    provNote("provkeystate", "", false);
  } else if (shapes) {
    provNote(
      "provkeystate",
      "pii — " + picked.name,
      false,
    );
  } else {
    provNote(
      "provkeystate",
      picked.name + " has no value in ~/.loom/pii.json yet — paste the key to store it there",
      false,
    );
  }
}
/**
 * **CHOOSING A SERVICE IS ONE ANSWER, NOT TWO**: the endpoint in the box IS the
 * service, so the key variable that goes with it follows it - "choosing one fills BOTH baseUrl and keyEntry".
 *
 * WHAT IS TYPED IS STILL WHAT COUNTS: a value that matches no suggestion changes nothing beyond the box,
 * and a match marks BOTH fields as the person's own - so a later protocol press cannot clear a choice that
 * was made deliberately (settingsState.provTouched).
 */
function provServiceChosen() {
  var typed = provValue("provurl");
  var services = provProtocolServices(settingsState.provProtocol);
  for (var i = 0; i < services.length; i++) {
    if (services[i].baseUrl !== typed) continue;
    settingsState.provTouched.provurl = true;
    settingsState.provTouched.provenv = true;
    provKeyPointAt(services[i].keyEntry);
    return;
  }
}
/**
 * THE PROTOCOLS THE FORM OFFERS, in the server's order - plus, when it is not already there, THE PROTOCOL OF
 * THE ENTRY BEING EDITED. An entry in the file is a fact: a form that cannot show what it is editing cannot
 * edit it, and saving must write back the protocol it read rather than converting somebody's entry.
 */
function provProtocolNames(chosen) {
  var names = settingsState.provState && settingsState.provState.protocols
    ? settingsState.provState.protocols.slice()
    : [];
  if (chosen && names.indexOf(chosen) === -1) names.push(chosen);
  return names;
}
/**
 * THE PLACEHOLDERS, which is where a default is STATED without being a value: an endpoint left empty means
 * the protocol's own, so the box NAMES it instead of filling itself in and making a default look like
 * something the person chose. A protocol that owns no endpoint but HAS SERVICES shows the FIRST SERVICE's
 * endpoint - the openai protocol's first is OpenAI itself, https://api.openai.com/v1 - which is a fact about
 * a service rather than a default the entry has. The same rule for the variable name, and for the numbers.
 */
function provPlaceholders(protocol) {
  var info = provProtocolInfo(protocol);
  var services = provProtocolServices(protocol);
  var url = document.getElementById("provurl");
  if (url) {
    if (info.baseUrl) url.placeholder = info.baseUrl;
    else if (services.length) url.placeholder = services[0].baseUrl;
    else if (protocol === "bedrock") {
      url.placeholder =
        "optional: the region and profile decide the endpoint unless one is named here";
    } else if (protocol === "scripted") url.placeholder = "not used: this protocol runs a script";
    else url.placeholder = "the endpoint this protocol is called at";
  }
  // THE DEFAULT KEY NAME IS STATED IN THE NAME BOX's placeholder, because the select above it is a list of
  // what this machine HAS and has no placeholder of its own.
  var env = document.getElementById("provkeyname");
  if (env) {
    if (info.keyEntry) {
      env.placeholder = "the name ~/.loom/pii.json stores this key under, e.g. " + info.keyEntry;
    } else if (protocol === "bedrock") {
      env.placeholder = "not used: bedrock resolves its credentials from the chain";
    } else if (protocol === "scripted") env.placeholder = "not used: this protocol reads no key";
    else env.placeholder = "not used by this protocol";
  }
  var model = document.getElementById("provmodel");
  if (model) {
    model.placeholder = PROV_MODEL_HINT[protocol] || "the model id this provider is called with";
  }
  // **THE TWO NUMBERS**, and their defaults are STATED rather than implied: the window's
  // number comes from the answer, and the cap's default has no number to state - the adapter decides it, and
  // openai sends none - so the box says that in words.
  var d = provWindowDefault();
  var ctx = document.getElementById("provmaxctx");
  if (ctx) {
    ctx.placeholder = d ? "empty uses the default: " + d + " tokens" : "empty uses the default";
  }
  var tok = document.getElementById("provmaxtok");
  if (tok) tok.placeholder = "empty uses the provider's own default (the adapter decides)";
}
/**
 * A PROTOCOL WAS CHOSEN: the untouched fields are CLEARED, the placeholders restated and the SUGGESTIONS
 * redrawn for the protocol now in force. NOTHING IS WRITTEN AS A VALUE, which is the whole difference from
 * a named service: the protocol's endpoint and variable are its own, and a person who wants this entry to
 * carry them types them or picks a service.
 */
function provChangedProtocol(protocol) {
  // THE FIELDS THIS PRESS IS ABOUT TO CLEAR ARE THE ONES A CHECK STOOD FOR, so the answer goes with them:
  // a result about a protocol that is no longer on screen is the same wrong-row fact, one field smaller.
  provCheckReset();
  if (!settingsState.provTouched.provmodel) provSet("provmodel", "");
  if (!settingsState.provTouched.provurl) provSet("provurl", "");
  if (!settingsState.provTouched.provenv) {
    provKeyDefault(protocol);
    // THE OLD PROTOCOL'S NAME IS NOT THE NEW PROTOCOL'S: an untouched row therefore pins NOTHING on the
    // next save (`provKeyForSave`), exactly as the endpoint box is emptied rather than carried over.
    settingsSet({ provKeyWas: "" });
  }
  provPlaceholders(protocol);
  provDrawServices(protocol);
}
/** Watch one field, once per load: what the flag means is 'typed in since this form was filled in'. */
function provWatchField(id) {
  var el = document.getElementById(id);
  if (el) {
    el.oninput = function () {
      settingsState.provTouched[id] = true;
    };
  }
}
/**
 * ONE BIT OF A ROW'S LINE, with a class of its own: the mark and the name are two facts, so they are two elements
 * rather than one string - which is also what lets a test read them apart.
 */
function provBit(cls, text) {
  var s = document.createElement("span");
  s.className = cls;
  s.textContent = text;
  return s;
}
/**
 * ONE ROW OF THE MODEL LIST: what the row IS, and the two things a person does to it.
 *
 * **A ROW SAYS ONE FACT** (the owner, 2026-11-24). It is the entry's name - the model, as this page has always
 * called it - with a `✓` in front when it is the one new sessions run on, and `edit` and `delete` beside it. What
 * the row used to be was a card: a name line, then a meta line carrying the protocol, the model, the endpoint and
 * the window, then a strip of three buttons - four statements of the same entry, which is the "cards repeating the
 * model's name in a second style" the owner struck out.
 *
 * THE NAME IS THE 'USE THIS' PRESS. That verb has to stay reachable (a list you can run from but never correct, or
 * correct but never run from, is a list with a hole), and the row's own subject is the only honest place for it:
 * pressing the model makes new sessions run on it, which is exactly what the old `default` button did. The `✓` and
 * the row's class both move with it, and so does the sentence on the list's line, so nothing here is silent.
 *
 * A KEY IS NOWHERE IN THIS ROW, because a key is nowhere in the answer (`provider_api.ts` names its fields one by
 * one). `data-name`, `data-use`, `data-edit` and `data-delete` are what the rigs press, and they are unchanged.
 */
function provListRow(entry, runningName) {
  var inUse = entry.name === runningName;
  // **THE MODEL LIST IS A ROW LIST LIKE EVERY OTHER ONE** (owner, 2026-12-01: 图3里的模型列表是好的…row要兼容模型列表这样方便第二步).
  // It used to be its own component - `.modelrow`, a `.rowcontent`, a `.blockacts.two` and a grid inside the name button -
  // and it is the same four slots every other row has: the state cell is the check (a fixed cell, so every name starts
  // at one x whether or not it is the one in use), the title is the entry's name, the content line is the model id, and
  // the action line is `edit` at its left and `delete` at its right.
  // ONE PRESS TARGET: the whole content line makes the entry the default, which is what the row did when the name
  // and the id were two lines of one button.
  // **THE PRESS IS THE ROW'S OWN LINK, NOT A BUTTON INSIDE IT** (2026-12-01): a row draws ONE anchor, and a control
  // nested in an anchor is not a thing a browser will let a person press. So the entry is picked by pressing the row,
  // and what a press does is a listener on the link - the same press the button made, on the element the row draws.
  var pick = document.createElement("a");
  pick.className = "blockmain";
  pick.setAttribute("data-use", entry.name);
  pick.title = inUse
    ? entry.name + " is the model new sessions run on"
    : "Make " + entry.name + " the model new sessions run on";
  // THE WHOLE THING, FOR A READER THAT CANNOT SEE THE TWO LINES: `name · model`, on the press, so it has ONE name and
  // it carries both halves.
  pick.setAttribute("aria-label", entry.model ? entry.name + " · " + entry.model : entry.name);
  pick.onclick = provUsePressed(entry.name);
  // TWO ACTIONS, ONE LINE: edit at the row's left edge, delete at its right, and the row's width is the distance
  // between them. `edit` is a word at the left; `delete` is the one destructive control here and carries the theme's
  // danger colour AND asks before it acts (provDeleteWarning).
  // **THE STRIP IS Row'S** (2026-12-03): this built a blockacts div and handed it to Row, which wrapped it in a
  // blockacts of its own. A fragment's children become the strip's children, so the row's own rule draws them.
  var acts = document.createDocumentFragment();
  // **THE PRESSES ARE THE PRODUCT'S `.blockaction`, NOT A CLASS THIS LIST MADE UP** (owner, 2026-12-03: the model list
  // and the door disagreed about where a destructive press sits). `.modelact` was a second name for the same
  // control, so the vocabulary's `.blockaction.danger` - red, flush right - never reached this row. `Button` is the
  // component that draws one, and `kind: "danger"` is what a delete is.
  var edit = Button({
    children: "edit",
    attributes: {
      "data-edit": entry.name,
      title: "Change " + entry.name +
        " in the form (its name too: that makes a new entry and removes this one)",
    },
  });
  edit.onclick = provEditPressed(entry.name);
  acts.appendChild(edit);
  var del = Button({
    kind: "danger",
    children: "delete",
    attributes: {
      "data-delete": entry.name,
      title: "Remove " + entry.name + " from the configuration",
    },
  });
  del.onclick = provDeletePressed(entry.name);
  acts.appendChild(del);
  // THE PROVIDER ROW IS A BLOCK: its right-hand slot is the check when this entry is the one in use.
  var drawn = Block({
    // BOTH LINES WRAP (owner, 2026-11-26): the profile name is what he chose, and a cut hides it.
    title: Title({ size: "row", wrap: true, children: entry.name }),
    titleL: null,
    right: inUse ? String.fromCharCode(10003) : null,
    body: entry.model ? entry.model : null,
    acts: acts,
    href: "",
    current: inUse,
    className: "modelrow" + (inUse ? " current" : ""),
  });
  // **THE LINK THE ROW DRAWS IS THE PRESS, SO THE PRESS'S OWN ATTRIBUTES GO ON IT** (2026-12-01): the row builds the
  // anchor, and this is where what a press means is attached - the entry's name, and the one listener that makes it
  // the model new sessions run on. `data-use` is what the provider tests and the page's own handlers look for.
  var link = null;
  for (var k = 0; k < drawn.children.length; k++) {
    if (drawn.children[k].className === "blockmain") link = drawn.children[k];
  }
  if (link) {
    link.setAttribute("data-use", entry.name);
    link.title = pick.title;
    link.setAttribute("aria-label", pick.getAttribute("aria-label"));
    link.onclick = provUsePressed(entry.name);
  }
  // **THE WORDS START AT THE ROW'S EDGE AND THE CHECK HANGS IN THE PADDING** (owner, 2026-12-01): `lead` is the row's own
  // class for that shape - the head pays --row-lead and pulls itself back by the same amount - so the name lines up with
  // the id under it and with `edit`, and the check sits left of all three.
  // THE KIND IS THE BLOCK CLASS (2026-12-04): passed as className.
  drawn.setAttribute("data-name", entry.name);
  // THE ROW THE LAST SAVE WROTE, for the one draw that follows it (settingsState.provJustSaved): an ATTRIBUTE rather than another
  // class, because the class says which entry RUNS and this says 'you have just saved this one'.
  if (entry.name === settingsState.provJustSaved) drawn.setAttribute("data-saved", "1");
  return drawn;
}
/** THE LIST, drawn from the answer: one row per saved entry, the running one marked. */

/**
 * **THE PAGE SHIPS THE LIST; THIS FILLS IT** (2026-12-02). A settings list is a `<ul class="blocklist">` in the document
 * (`shared/settings_view.ts`), so the rows are its `<li>`s - appending a second blocklist inside it would be a list of one
 * item whose item is a list. `blocklist()` is still what a caller with no container of its own uses.
 */
function fillRowlist(box, rows) {
  box.textContent = "";
  for (var i = 0; i < rows.length; i++) {
    var li = document.createElement("li");
    li.appendChild(rows[i]);
    box.appendChild(li);
  }
}

function provDrawList(list, runningName) {
  var box = document.getElementById("provlist");
  if (!box) return;
  box.textContent = "";
  var drawn = [];
  for (var i = 0; i < list.length; i++) {
    drawn.push(provListRow(list[i], runningName));
  }
  // **THE CONTAINER IS ALREADY THE LIST** (2026-12-02): the page ships a <ul class="blocklist">, so the rows go into IT -
  // a second blocklist inside it was a list of one item whose item was a list.
  fillRowlist(box, drawn);
}

/**
 * **'USE THIS': ONE ENTRY BECOMES THE MODEL NEW SESSIONS RUN ON** - and it answers AT ONCE, which is why it
 * is not the write a save does.
 *
 * IT POSTS A ROUTE OF ITS OWN, /apis/provider/default, which writes ONE field: the spec a new session is handed.
 * THERE IS NOTHING TO VERIFY THERE, and that is the point rather than a shortcut - the entry is not touched,
 * and it was verified when it was saved. Through POST /apis/provider this call spent the ADAPTER'S TIMEOUT
 * (measured at ~20s against an address nothing answers) before the row moved, so picking a row could look
 * like nothing had happened. What comes back is the state, so the mark, the control's label and the list move
 * together in one round trip, with no reload and nothing to wait for.
 *
 * THE ENTRY'S OWN FIELDS ARE NOT SENT - only the name - so a request that moves the default cannot drop an
 * endpoint, a variable name or the key, none of which this page has ever held.
 */
async function provUse(name) {
  var list = settingsState.provState && settingsState.provState.saved
    ? settingsState.provState.saved
    : [];
  var picked = null;
  for (var i = 0; i < list.length; i++) {
    if (list[i].name === name) picked = list[i];
  }
  if (!picked) return;
  if (!picked.model) {
    // NOTHING TO POINT THE SPEC AT: 'name:' is not a model, and the route would refuse it anyway.
    provNote("provmsg", "no model is saved for " + name + ": press edit and give it one", true);
    return;
  }
  provNote("provmsg", "making " + name + " the model new sessions run on…", false);
  var got = await provPost("/apis/provider/default", { name: picked.name });
  if (!got) return;
  if (!got.ok) {
    provFailed(got, "the pick");
    if (got.state) drawProvider(got.state);
    return;
  }
  if (got.state) drawProvider(got.state);
  // NOT 'verified' AND NOT 'not verified': this route makes no live call, so there is no verification to report
  // - the entry's own answer was given when it was saved, and the row has carried it since.
  provNote("provmsg", "new sessions run on " + (got.spec || picked.name), false);
}
/** ONE ROW'S 'use this', bound to the name it acts on. */
function provUsePressed(name) {
  return function () {
    void provUse(name);
  };
}
/**
 * **'DELETE': THE ENTRY GOES, AND THE DEFAULT GOES WITH IT WHEN IT WAS THE DEFAULT**. The route answers
 * 'clearedDefault', and the state that comes back with it is what redraws this section - so removing the
 * model that was running leaves the sidebar reading 'add model' and the list showing what is left, with
 * nothing dangling in the file.
 *
 * THE OTHER ENTRIES ARE NOT TOUCHED: one name leaves 'providers', and the route writes everything else back
 * exactly as it read it.
 *
 * **IT ASKS FIRST**: this is destructive and there is no undo, so it goes through the same 'confirm' this
 * page already uses for its other destructive controls (deleting a session, and the control at the bottom of
 * this section in a dev checkout - WHICH IS NOT NAMED HERE ON PURPOSE: a release strips that control from
 * these bytes by its own words, and a mention in a comment is enough to put the name back on the page.
 * Measured: one such comment cost tests/loombot_close_test.ts its 'in prod there is NO control' assertion). One
 * short line, naming the row - and when the row is the one new sessions run on, saying the extra thing that
 * costs: there is no model until one is added.
 */
/**
 * **WHAT THE MODEL BLOCK LOSES, IN ONE SENTENCE, AND IT IS THE CARD'S** (the owner, 2026-11-27): the confirm mode
 * says what disappears, and says the half a person cannot see - that this entry is the one new sessions run on,
 * so there is no model at all until another is added. The other entries are not touched, and that needs no
 * sentence: the list under the card is the answer to it.
 */
function provLoss(name) {
  return name === provRunningName()
    ? name +
      " disappears from the list, and it is the one new sessions run on - so new sessions have no model " +
      "until you add one."
    : name + " disappears from the list.";
}
async function provDelete(name) {
  // THE CONFIRM HAS ALREADY BEEN ANSWERED, IN THE CARD (`provDeletePressed`): `confirm()` is gone from this page,
  // because its two buttons are the browser's words in the browser's shape and on a phone it covers the row it is
  // asking about.
  provNote("provmsg", "deleting " + name + "…", false);
  var got = await provPost("/apis/provider/delete", { name: name });
  if (!got) return;
  if (!got.ok) {
    provFailed(got, "the delete");
    if (got.state) drawProvider(got.state);
    return;
  }
  // A FORM ADDRESSED TO THE ENTRY THAT JUST WENT IS CLOSED, or saving it would put that entry back into
  // existence under a name somebody has just removed.
  if (settingsState.provName === name) {
    settingsSet({ provFormOpen: false });
    settingsSet({ provName: null });
    // AN EDITOR CLOSED BY THE ENTRY GOING AWAY SAID NOTHING THAT SURVIVES ITS ROW.
    provCheckReset();
  }
  if (got.state) drawProvider(got.state);
  provNote(
    "provmsg",
    got.clearedDefault
      ? "deleted " + name + " — new sessions have no model now"
      : "deleted " + name + (got.spec ? " — new sessions still run on " + got.spec : ""),
    false,
  );
}
/** ONE ROW'S 'delete': the card asks, in the row's own name, and the press in it is the delete. */
function provDeletePressed(name) {
  return function () {
    dialogConfirm({
      title: "delete " + name,
      loss: provLoss(name),
      label: "delete",
      act: function () {
        return provDelete(name);
      },
    });
  };
}
/**
 * ONE ROW'S 'edit': the form says what that entry says, and the name it saves under is THAT entry's name. A
 * form filled from an entry is NOT a new one, so the name box stops following the model box here: an edit
 * that renamed itself because the model changed would be a new entry rather than a correction.
 */
function provEditPressed(name) {
  return function () {
    var list = settingsState.provState && settingsState.provState.saved
      ? settingsState.provState.saved
      : [];
    var picked = null;
    for (var i = 0; i < list.length; i++) {
      if (list[i].name === name) picked = list[i];
    }
    if (!picked) return;
    settingsSet({ provFormOpen: true });
    // A NEW OPENING IS A NEW EDITOR: whatever the LAST one was told is not this entry's fact.
    provCheckReset();
    settingsSet({ provName: picked.name });
    // A PICK IS A FRESH STATEMENT about the boxes: what was in them before is not 'typed since the form was
    // filled in', so a protocol button pressed after an edit may move them again.
    settingsSet({ provTouched: {} });
    provSet("provname", picked.name);
    // **THE ENTRY'S OWN PROTOCOL IS KEPT, and the name box says the name it already has** - so a save that
    // changes nothing puts the entry back exactly as it was, and a save that changes the MODEL is still the
    // same entry (a save that changes the NAME is a rename: see provSave).
    settingsSet({ provProtocol: picked.protocol });
    provSet("provmodel", picked.model || "");
    provSet("provurl", picked.baseUrl || "");
    provSet("provkeyvalue", "");
    settingsSet({ provKeyWas: picked.keyEntry || "" });
    provKeyPointAt(picked.keyEntry || provProtocolInfo(picked.protocol).keyEntry || "");
    provSet("provmaxctx", picked.maxContext ? String(picked.maxContext) : "");
    provSet("provmaxtok", picked.maxTokens ? String(picked.maxTokens) : "");
    provDrawProtocols(settingsState.provProtocol);
    provDrawServices(settingsState.provProtocol);
    provProtocolBits();
    provPlaceholders(settingsState.provProtocol);
    provApplyView();
    // AND THE CARET IS THE CARD'S: 'edit' is a press that says 'here', and the card puts the caret in the first
    // field of the body it was handed -- one rule for every dialog, on this page and the drawer's (dialogFocus).
  };
}
/**
 * **'ADD MODEL'**: the form, EMPTY, addressed to a name that does not exist yet, so a save from here CREATES
 * an entry and leaves every other one alone.
 *
 * A FORM THAT IS ALREADY A NEW ENTRY IS LEFT AS IT IS. This is also what the settings page shows when nothing
 * is configured, and neither door may throw away what somebody typed into a new entry they have not saved yet.
 * The test is settingsState.provName being null, which is the same condition the name box follows the model box under.
 */
function provStartAdd() {
  // A PRESS ON 'ADD A MODEL' IS A PERSON ASKING FOR THE CARD, on a machine with nothing configured included -
  // so the 'it was dismissed' flag that keeps an empty page's dialog shut is cleared here.
  settingsSet({ provEmptyDismissed: false });
  if (settingsState.provName !== null) {
    settingsSet({ provName: null });
    settingsSet({ provTouched: {} });
    provSet("provname", "");
    provSet("provmodel", "");
    provSet("provurl", "");
    provSet("provkeyvalue", "");
    settingsSet({ provKeyWas: "" });
    provKeyDefault(settingsState.provProtocol);
    // AND THE WINDOW, which belongs to the ENTRY: a new one starts with none rather than inheriting the last
    // entry's - the same rule the endpoint and the variable name already follow here.
    provSet("provmaxctx", "");
    provSet("provmaxtok", "");
    provChangedProtocol(settingsState.provProtocol);
  }
  settingsSet({ provFormOpen: true });
  // THE SAME RULE AS 'edit': a new opening starts with nothing said about it.
  provCheckReset();
  provApplyView();
  // A PRESS THAT OPENS THE FORM PUTS THE CARET IN IT: 'add model' is somebody saying 'let me type', and a
  // keyboard user who pressed it must not have to travel from the top of the page down to the box -- and the card
  // state that opens the form WITHOUT a press is a machine with nothing configured (provApplyView), and that
  // path does not come through here - so arriving at /settings never steals the caret.
}
/**
 * **CANCEL: THE DRAFT GOES AND THE STORED ENTRY IS UNTOUCHED** (Xiaohu, 2026-10-05: 'there must be a way to
 * abandon an edit').
 *
 * IT SENDS NOTHING - there is no request in it at all, so the file cannot have changed - and the form is
 * re-filled from the answer the page already holds, which is what makes the NEXT 'edit' of that row open the
 * STORED entry rather than the abandoned draft. Esc calls this too (the keydown at the end of this section):
 * the button is the phone's way out and the key is the desktop's, which is the rename dialog's own rule.
 *
 * NOTHING HAPPENS WITH NO LIST TO GO BACK TO: with nothing configured the form IS the page (provApplyView),
 * so there is no view to return to and the button is not even drawn.
 */
function provCancel() {
  // **IT ALWAYS ANSWERS, WHICH IS THE SHEET'S RULE AND NOT THE OLD FORM'S** (2026-11-27): the card has two
  // controls in every mode, so cancel is on the screen even on a machine with no list to go back to - and what it
  // returns to there is the empty state and the `add a model` row, which is a page a person can act on.
  settingsSet({ provFormOpen: false });
  settingsSet({ provEmptyDismissed: true });
  settingsSet({ provName: null });
  settingsSet({ provTouched: {} });
  provCheckReset();
  dialogClose();
  if (settingsState.provState) drawProvider(settingsState.provState);
  else provApplyView();
}
/**
 * **THE NAME BOX FOLLOWS THE MODEL BOX**, and only while the form is NOT addressed to an entry that already
 * exists: the model id is the identity a person has in hand, so a second save of a second model cannot land
 * on the first entry. The box is editable and typing in it is final: the flag settingsState.provTouched.provname is what
 * stops the model box from writing over a name somebody chose.
 */
function provNameFromModel() {
  if (settingsState.provName !== null || settingsState.provTouched.provname) return;
  provSet("provname", provValue("provmodel"));
}
/**
 * THE PROTOCOLS, AS A LIST of pressable buttons - never a 'select': on a phone a select is a modal the
 * keyboard fights with. The chosen one carries 'on', which is the ONLY thing that says which is chosen: a
 * press rebuilds the whole list, so nothing may depend on a button staying in place.
 *
 * THE LABEL IS THE PROTOCOL ITSELF, which is the same word the config file's field holds - so what is
 * pressed and what is written are one thing, and there is nothing to translate.
 */
function provDrawProtocols(chosen) {
  var box = document.getElementById("provprotocols");
  if (!box) return;
  box.textContent = "";
  var names = provProtocolNames(chosen);
  for (var i = 0; i < names.length; i++) {
    var b = document.createElement("button");
    b.type = "button";
    b.className = "provprotocol" + (names[i] === chosen ? " on" : "");
    b.textContent = names[i];
    b.setAttribute("data-protocol", names[i]);
    b.setAttribute("data-focus", "provprotocol " + names[i]);
    b.onclick = provProtocolPressed(names[i]);
    box.appendChild(b);
  }
}
function provProtocolPressed(protocol) {
  return function () {
    // A PRESS ON THE PROTOCOL THAT IS ALREADY ON CHANGES NOTHING: its defaults are already in force, and a
    // press under somebody's finger must not wipe the model box they were in the middle of filling in.
    var same = protocol === settingsState.provProtocol;
    settingsSet({ provProtocol: protocol });
    provDrawProtocols(protocol);
    provProtocolBits();
    if (same) {
      provPlaceholders(protocol);
      provDrawServices(protocol);
    } else {
      provChangedProtocol(protocol);
    }
  };
}
/**
 * BEDROCK HAS NOTHING TO TYPE, so the key fields give way to the diagnostics: which profile and region this
 * entry pins, and - pressing Verify, which is the same button on every protocol - whether the AWS chain
 * actually resolves. The static half is drawn from the state; the chain check is a call, because it can reach SSO and
 * the network and a page load should not wait on that.
 */
function provProtocolBits() {
  var bedrock = settingsState.provProtocol === "bedrock";
  // **THE ONE PROTOCOL THAT IS A SIGN-IN RATHER THAN A CREDENTIAL** (2026-11-06): `chatgpt` has no endpoint of
  // its own to name and no key variable at all - it reads the token Codex CLI wrote - so the two fields that
  // would ask for those give way to ONE block that says whether this machine is signed in and carries the one
  // press that fixes it. The model box stays: a model id is not a credential.
  var chatgpt = settingsState.provProtocol === "chatgpt";
  provShow("provurlrow", !chatgpt);
  provShow("provkeys", !bedrock && !chatgpt);
  provShow("provcodex", chatgpt);
  provShow("provbedrock", bedrock);
  if (chatgpt) {
    // THE LAST ANSWER FIRST, so a redraw does not flash the block empty, and then a re-read - which is what
    // makes coming back to this form after finishing in a browser worth doing.
    provCodexDraw();
    void provCodexRefresh();
  } else {
    provCodexUnwatch();
  }
  // THE ENDPOINT IS THE POINT FOR ONE PROTOCOL: openai is 'aim at a server of your own', so the field it needs
  // is marked. bedrock's address comes from its region, and every other protocol has a default of its own.
  var url = document.getElementById("provurl");
  if (url) url.className = "provfield" + (settingsState.provProtocol === "openai" ? " point" : "");
  var box = document.getElementById("provbedrock");
  if (!bedrock || !box) return;
  var b = settingsState.provState && settingsState.provState.bedrock
    ? settingsState.provState.bedrock
    : {};
  var bits = [];
  bits.push(b.profile ? "profile " + b.profile : "profile (from the credential chain)");
  bits.push(b.region ? "region " + b.region : "region (resolved on this machine)");
  if (b.endpoint) bits.push("endpoint " + b.endpoint);
  bits.push("Verify asks the chain whether it resolves");
  box.textContent = "aws  " + bits.join("   ");
  box.hidden = false;
}
// ==================================================================================================
// THE CHATGPT SIGN-IN BLOCK: ONE LINE FROM loombot, AND ONE PRESS.
//
// WHAT IT IS NOT: a credential form. A ChatGPT plan arrives as the OAuth token Codex CLI wrote at
// `~/.codex/auth.json`, so there is nothing here to paste, nothing to name and nothing to reveal - the same
// rule the key box follows (a NAME, never a value) taken one step further, because there is not even a name.
//
// WHAT IT IS: the answer to one question a person can act on - is THIS MACHINE signed in - and the one press
// that fixes it when it is not. Both halves belong to loombot (`loombot/codex_signin.ts`): the page cannot read a
// file on the machine that runs the sessions, and it cannot start a process there either. So every word in
// the block is the server's, printed verbatim, and the page's whole job is to decide what to SHOW.
//
// THE PRESS IS DRAWN WHERE IT COULD DO SOMETHING and nowhere else, and that is what makes one press enough:
// `absent`, `expired` and `refused` are the three states a sign-in fixes, `ready` has nothing to fix, and
// `signing-in` IS the press (a second one would start a second login, which the route refuses anyway).
// ==================================================================================================
/** The last answer `GET /apis/provider/codex` gave, or null before the first one arrives. */
/** The re-read's timer, and how often: three seconds, a hundred and one times, which is the route's five
 *  minutes and then silence - the bound is the server's, and this only has to stop asking before it. */
var PROV_CODEX_EVERY_MS = 3000;
var PROV_CODEX_TICKS = 101;
/**
 * THE BLOCK, DRAWN FROM THE LAST ANSWER: the state's line, the one line of how when the answer carries one
 * (`hint`, which is loombot's for the same reason `said` is), and one press. `press` is the SERVER's word
 * rather than a rule re-derived here - a page that decided for itself which states are pressable would be a
 * second place for that rule to be wrong, and it is exactly the kind of sentence this file prints rather than
 * composes. The same goes for WHICH states get a line of how: two states have a question and the rest are
 * answers, and that is a fact about the five states, which live in `loombot/codex_signin.ts`.
 */
function provCodexDraw() {
  var bit = settingsState.provCodex;
  if (!bit) {
    // NOT A STATE, AND NOT AN ERROR: the first answer has not arrived yet, and a block that said "not signed
    // in" before anybody asked would be the page inventing a fact about a file it has never seen.
    provNote("provcodexstate", "checking the sign-in…", false);
    provNote("provcodexhint", "", false);
    provShow("provcodexgo", false);
    return;
  }
  provNote("provcodexstate", String(bit.said || ""), bit.state === "refused");
  // **THE HOW, IN THE SERVER'S WORDS TOO** (`loombot/codex_signin.ts` `hintFor`): which states get a line is a
  // rule about the five states, and the states are loombot's - so this prints what arrived and hides itself when
  // nothing did (`provNote` empties and hides on an empty string). One exception to the state line's styling
  // and not to its source: a refusal is bad news and turns the state line red, while this line is an
  // instruction either way, so it keeps the plain .provnote.
  provNote("provcodexhint", String(bit.hint || ""), false);
  provShow("provcodexgo", !!bit.press);
}
/** Stop the re-read: the state moved on, the protocol did, or the five minutes ran out. */
function provCodexUnwatch() {
  if (!settingsState.provCodexTimer) return;
  clearInterval(settingsState.provCodexTimer);
  settingsSet({ provCodexTimer: 0 });
}
/** Ask loombot again, and draw the answer for the protocol that is on screen - and only for that one. */
async function provCodexRefresh() {
  var got = null;
  try {
    var res = await authedFetch("/apis/provider/codex");
    if (res !== null) got = await res.json();
  } catch {
    got = null;
  }
  // A PROTOCOL PRESS WHILE THIS WAS IN FLIGHT: the answer is still honest, but it is about a block that is no
  // longer on screen, so it is kept and not drawn.
  if (!got) {
    settingsSet({ provCodex: null });
  } else {
    settingsSet({ provCodex: got });
    if (got.state === "signing-in") provCodexWatch();
  }
  if (settingsState.provProtocol === "chatgpt") provCodexDraw();
}
/** Re-read while a sign-in runs: it ends when the state does, when the form stops showing chatgpt, or at the
 *  same five minutes the route kills the login at. */
function provCodexWatch() {
  if (settingsState.provCodexTimer) return;
  settingsSet({ provCodexTicks: 0 });
  // THIS INTERVAL IS A POLL, AND WHY NO EVENT REPLACES IT YET (2026-12-20): loombot learns that a sign-in has LANDED
  // only when the route is read (the credential file's mtime, `loombot/codex_signin.ts` `state`), and the five-minute
  // bound is also judged on a read. The panel socket's `provider` nudge (`loombot/routes.ts`) is sent from the 250 ms
  // projection loop and no page handles it. Replacing this needs the route to raise the change itself (the login's
  // exit, a timer at the bound, the file landing) and a page handler for the frame.
  var timer = setInterval(function () {
    settingsSet({ provCodexTicks: settingsState.provCodexTicks + 1 });
    if (
      settingsState.provCodexTicks > PROV_CODEX_TICKS || !settingsState.provCodex ||
      settingsState.provCodex.state !== "signing-in"
    ) {
      provCodexUnwatch();
      return;
    }
    // **THE PROTOCOL IS THE WHOLE GUARD, NOT `settingsState.provFormOpen`** (measured 2026-11-06, in a real browser): the
    // form on a machine with NOTHING configured is drawn open by `provApplyView` while `settingsState.provFormOpen` stays
    // false - it is the variable a press sets - so a tick guarded by it never fetched and a sign-in that landed
    // was never noticed. `chatgpt` being the protocol IS the block being on screen (`provProtocolBits`).
    if (settingsState.provProtocol !== "chatgpt") {
      provCodexUnwatch();
      return;
    }
    void provCodexRefresh();
  }, PROV_CODEX_EVERY_MS);
  settingsSet({ provCodexTimer: timer });
}
/**
 * **THE ONE PRESS: `sign in with Codex`.** It STARTS A PROCESS on the machine loombot runs on - `codex login`,
 * which opens the browser flow - so what comes back is the state rather than an answer about a token, and the
 * block is drawn from it. A second press while one runs does nothing twice over: the press is not drawn, and
 * the route is single-flight (`loombot/codex_signin.ts`) for the case where it is pressed anyway.
 */
async function provCodexStart() {
  if (settingsState.provCodex && settingsState.provCodex.state === "signing-in") return;
  provNote("provcodexstate", "starting the sign-in…", false);
  provShow("provcodexgo", false);
  // NO BODY AND NO LINE OF ITS OWN: the route takes nothing, and this call's failures belong in the block.
  var got = await provPost("/apis/provider/codex", null, null);
  if (!got) {
    provNote("provcodexstate", "loombot did not answer", true);
    return;
  }
  if (!got.ok) {
    // THE PROCESS ITSELF COULD NOT START (a permission, or a binary that vanished since the PATH check). The
    // route says why, and that sentence is the block's line - there is no sixth state to invent.
    provNote("provcodexstate", String(got.reason || "loombot refused it"), true);
    return;
  }
  settingsSet({ provCodex: got });
  if (settingsState.provProtocol === "chatgpt") provCodexDraw();
  if (got.state === "signing-in") provCodexWatch();
}

/**
 * ONE DRAW, from the page's own embedded answer or from a fetch: the control's label, the empty state, the
 * warnings and notices, the list, the form, and the key as SET / NOT SET.
 *
 * THE LABEL IS THE STATE. 'model: <name>' or 'add model' is what the sidebar says without being opened,
 * which is the same always-worth-it item the terminal greeting answers ('am I pointed at the right thing').
 */
function drawProvider(state) {
  if (!state) return;
  settingsSet({ provState: state });
  // **THE DRAWER'S ROW SAYS A PLACE, NOT A STATE** (the owner, 2026-11-24). It read `model: <name>` - or
  // `add model` - because the model chip WAS the model's door. It is `Settings ›` now, words in the markup that
  // this script never touches: a label the script owns is a label that says something untrue until the script runs,
  // and this one has nothing to say. What the model IS is the settings page's FIRST BLOCK, one press away, drawn by
  // the answer below - so the fact did not leave the product, it moved one level in.
  // THE EMPTY STATE, THE WARNINGS AND THE SERVER'S OWN NOTICES, above the rows and under the block's label: a
  // machine with nothing configured reads "no model is configured yet" here, and an entry that names a key
  // variable beating the file's key reads the server's sentence verbatim rather than a sentence of this page's.
  provNote("provempty", state.empty || "", false);
  provNote("provwarn", state.warning || "", true);
  var notices = document.getElementById("provnotices");
  if (notices) {
    notices.textContent = "";
    for (var n = 0; n < (state.notices || []).length; n++) {
      var notice = document.createElement("p");
      notice.className = "provnote";
      notice.textContent = state.notices[n];
      notices.appendChild(notice);
    }
  }
  var e = state.entry;
  // **THE LIST IS DRAWN ON EVERY ANSWER**, with the running entry marked: it is the thing a save or a 'use
  // this' has just changed.
  provDrawList(state.saved || [], provRunningName());
  // THE MARK ON THE ROW A SAVE JUST WROTE IS A REPLY TO THAT PRESS, so it lasts exactly one draw.
  settingsSet({ provJustSaved: null });
  // AND THE FORM, which is filled from the entry the answer NAMES - unless that form is OPEN, in which case it
  // is somebody's draft. That guard is what stops a REFUSED save's own answer from clearing the name and the
  // model the person is in the middle of correcting.
  if (!settingsState.provFormOpen) {
    // THE NAME THIS FORM IS ADDRESSED TO: a name from the answer means an entry that EXISTS, and null means a
    // new one - which is the condition the name box follows the model box under (see provNameFromModel).
    settingsSet({ provName: e && e.name ? e.name : null });
    if (e && e.protocol) {
      // **AN ENTRY'S OWN PROTOCOL IS KEPT**: what is in the file is a fact, and a save from this form writes
      // THAT
      // back rather than quietly converting somebody's entry.
      settingsSet({ provProtocol: e.protocol });
    } else if (
      !settingsState.provProtocol ||
      provProtocolNames(settingsState.provProtocol).indexOf(settingsState.provProtocol) === -1
    ) {
      // KEEP THE CHOICE A PERSON MADE through a redraw that is not about the form, and otherwise land on the
      // first protocol the server offers.
      settingsSet({ provProtocol: provProtocolNames(null)[0] || null });
    }
    provDrawProtocols(settingsState.provProtocol);
    provDrawServices(settingsState.provProtocol);
    provSet("provname", e && e.name ? e.name : "");
    provSet("provmodel", e ? e.model : "");
    provSet("provurl", e && e.baseUrl ? e.baseUrl : "");
    // THE KEY ROW IS FILLED FROM THE ENTRY'S OWN keyEntry, else from the PROTOCOL's default name - the pair
    // of facts a session would resolve the key from. A value typed for an unsaved state goes with the draw.
    provSet("provkeyvalue", "");
    settingsSet({ provKeyWas: e && e.keyEntry ? e.keyEntry : "" });
    // AN ENTRY THAT PINS NO NAME POINTS AT THE PROTOCOL'S DEFAULT - and with no entry at all (an empty
    // machine) the protocol is the one the form just landed on, so the name box is filled from that too.
    var keyProto = e && e.protocol ? e.protocol : settingsState.provProtocol;
    provKeyPointAt(
      (e && e.keyEntry) || (keyProto ? provProtocolInfo(keyProto).keyEntry : "") || "",
    );
    // AN EMPTY BOX MEANS THE ENTRY DOES NOT PIN ONE, so an entry without a window shows an empty box rather
    // than the default written in as if somebody had chosen it.
    provSet("provmaxctx", e && e.maxContext ? String(e.maxContext) : "");
    provSet("provmaxtok", e && e.maxTokens ? String(e.maxTokens) : "");
  }
  // THE KEY ROW'S OWN LINE, said from what is PICKED: whether that name has a value in the pii list. It
  // replaced the old 'start loombot with X in its environment', which is not where a key lives any more.
  provKeyMode();
  // A DRAW IS A FRESH FORM, unless the form is OPEN: what somebody has typed into an open form stays 'theirs',
  // so a protocol press after a draw still cannot move it. The placeholders that state each protocol's own
  // defaults are set from the state that just arrived either way.
  if (!settingsState.provFormOpen) settingsSet({ provTouched: {} });
  provPlaceholders(settingsState.provProtocol);
  provProtocolBits();
  // THE MACHINE'S OWN BOX IS NOT DRAWN FROM HERE: it belongs to the daemon rather than to this form, and it
  // is filled once at load by the dev-only half of this script (daemonBind above). A release has neither.
  // **A DRAW NEVER NAVIGATES** - only provLoad does, and only on the first run. There is no line beside the control
  // to move any more (the owner, 2026-11-25: a bare sentence between `Settings` and `SESSIONS` read as debris), so
  // what says whether a model is configured is the page's own model block, drawn from this same answer.
  provApplyView();
}
/**
 * POST, read as JSON, and NEVER a key in a URL: every write here travels in a body. Returns the parsed
 * object, or null when there was no usable answer - in which case this has already said so on the page.
 *
 * authedFetch first, as refreshPanel does: a 401 is a lost cookie, and it is answered by RENEWING the
 * session rather than by reading a 401 body as JSON - which would turn 'log in again' into 'the server
 * refused'.
 */
/**
 * `at` is WHERE THIS CALL'S OWN FAILURES ARE SAID: the LIST'S line (#provmsg) by default, the FORM'S
 * (#provcheck) when the press was the form's, and nothing at all (null) when the caller is going to say it
 * itself - which is what a guarded caller needs, because 'loombot did not answer' for an editor that has
 * since closed is the same leak in a smaller size.
 */
async function provPost(path, body, at) {
  var res;
  try {
    res = await authedFetch(
      path,
      body === null ? { method: "POST" } : {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      },
    );
  } catch {
    if (at !== null) provNote(at || "provmsg", "loombot did not answer", true);
    return null;
  }
  if (res === null) return null;
  var got = {};
  try {
    got = await res.json();
  } catch {
    got = {};
  }
  return got;
}
/** What to say about an answer that is not ok, in one place: the server's reason, or the status - on the
 *  line that press belongs to (see provPost's own argument for what `at` is). */
function provFailed(got, what, at) {
  var reason = got && got.reason ? got.reason : "the server refused it";
  provNote(at || "provmsg", what + " did not work: " + reason, true);
}
/** 'verified — the model answered: X' or 'not verified: why' - the line it lands on has already said what was
 *  saved, so this word is about the CALL rather than about the write. */
function provSaid(got) {
  if (got.status === "verified") {
    return "verified" + (got.said ? " — the model answered: " + got.said : "");
  }
  var why = got.reason || (got.lines && got.lines.length ? got.lines.join(" ") : "no answer");
  return "not verified: " + why;
}
/** ONE PRESS: the config, then the key if one was typed, and the LAST live call is the word shown. */
async function provSave() {
  // **A SAVE IS ADDRESSED BY THE NAME BOX, AND AN EMPTY ONE IS REFUSED HERE**. The wire's own fallback is
  // what made two saves collide: with no name in the body the route addresses the entry the file's default
  // already names - or the PROTOCOL - so adding a second model OVERWROTE the first. The name is what stops
  // that,
  // so it is required on this side of the wire rather than left to that fallback.
  var name = provValue("provname");
  if (!name) {
    provNote(
      "provcheck",
      "a name is required: it is how this entry is saved, and what the list calls it",
      true,
    );
    return;
  }
  var model = provValue("provmodel");
  if (!model) {
    provNote("provcheck", "a model name is required", true);
    return;
  }
  // **THE openai PROTOCOL OWNS NO ENDPOINT, SO THE FORM DEMANDS ONE**. Without this the save writes an entry
  // that cannot run, and the person finds out at the next session instead - the worst place to learn it. The
  // suggestions make it one press, and nothing here fills it in for them: a URL in the file is a value
  // somebody chose. A protocol whose adapter calls its own URL needs nothing here.
  if (settingsState.provProtocol === "openai" && !provValue("provurl")) {
    provNote(
      "provcheck",
      "an endpoint is required: the openai protocol owns none, so this entry would have nothing to call - pick a suggestion or type your own",
      true,
    );
    return;
  }
  // THE KEY IS A NAME AND TRAVELS AS ONE (2026-10-05): this form holds no secret, so a save sends none, and
  // there is no second request to make afterwards. An EMPTY keyEntry box is sent as an empty string, which the
  // route reads as 'clear this field' - the entry then names no variable and the PROTOCOL's own is used,
  // which is exactly what an empty box means.
  // **ADDING A MODEL MAKES IT THE RUNNING ONE; EDITING ONE LEAVES THE RUNNING ONE ALONE**. 'What should new
  // sessions run on' has two different answers here: somebody ADDING an entry means to use it, and somebody
  // correcting an entry that is NOT running must not silently switch the machine over to it. So the default
  // moves when this save is ADDING (the form is not addressed to an entry that exists), or when it is
  // RENAMING the entry that IS running - where leaving it alone would leave the default naming a name the
  // rename is about to remove.
  // THE KEY ROW, READ ONCE HERE: the pii NAME a save would store the key under, and the VALUE typed in.
  var keySave = provKeyForSave();
  if (keySave.touched && keySave.isNew && !keySave.name) {
    // 'add new…' IS A NAME TO FILL IN. A save that sent it empty would silently unpin the entry's key.
    provNote(
      "provcheck",
      keySave.value
        ? "a name is required for a new key: it is what ~/.loom/pii.json stores the key under"
        : "pick a key from the list, or type a name for a new one",
      true,
    );
    return;
  }
  var keyEntry = keySave.name;
  var keyValue = keySave.value;
  var adding = settingsState.provName === null;
  var renaming = settingsState.provName !== null && settingsState.provName !== name;
  var movesDefault = adding || (renaming && settingsState.provName === provRunningName());
  provNote("provcheck", "saving…", false);
  var got = await provPost("/apis/provider", {
    name: name,
    protocol: settingsState.provProtocol,
    model: model,
    baseUrl: provValue("provurl"),
    keyEntry: keyEntry,
    // THE KEY'S VALUE, WHEN ONE WAS TYPED: the route writes `~/.loom/pii.json` FIRST and the config only
    // after that succeeded, so a refused key is an answer with its sentence and nothing written.
    ...(keyValue ? { keyValue: keyValue } : {}),
    // **THE ENTRY'S TWO NUMBERS TRAVEL AS TYPED**: an empty box is sent as '' and CLEARS the field - the entry
    // then does not choose, which is a different thing from choosing the default - and anything that is not a
    // whole positive count comes back refused by the route, in its own words, rather than being stored as
    // something a session would then have to interpret.
    maxContext: provValue("provmaxctx"),
    maxTokens: provValue("provmaxtok"),
    // **WHETHER THIS SAVE MOVES THE DEFAULT IS THE PAGE'S DECISION, SENT WITH THE REQUEST**. The server
    // writes the file's default unless it is told otherwise, so the intent travels here rather than being
    // inferred there: adding an entry (or renaming the running one) sends true, an edit sends false.
    setDefault: movesDefault,
  }, "provcheck");
  if (!got) return;
  if (!got.ok) {
    provFailed(got, "the save", "provcheck");
    if (got.state) drawProvider(got.state);
    return;
  }
  // ONE REQUEST, AND IT IS THE WHOLE SAVE. It used to be two - the config, then a write of the pasted value on
  // its own - because a secret had to be kept out of the config body. The variable's NAME is an ordinary field
  // and travels with the endpoint beside it, so there is no second half to fail alone and nothing to clear
  // afterwards.
  // **A RENAME IS A NEW ENTRY PLUS A REMOVAL OF THE OLD ONE, IN THAT ORDER**. The save above already wrote
  // the name in the box - and moved the file's default onto it - so what is left is the entry this form was
  // OPENED from, held in settingsState.provName. IN THIS ORDER because the two cannot be one request: the default already
  // names the new entry, so nothing dangles, and a failure down here leaves the old entry in place rather
  // than losing both. The answer says which of the two happened.
  var renamed = settingsState.provName !== null && settingsState.provName !== name
    ? settingsState.provName
    : null;
  if (renamed) {
    var gone = await provPost("/apis/provider/delete", { name: renamed });
    if (!gone) return;
    if (!gone.ok) {
      provFailed(gone, "the rename", "provcheck");
      provNote(
        "provcheck",
        "the new entry " + name + " is saved; " + renamed + " is still there",
        true,
      );
      if (gone.state) drawProvider(gone.state);
      return;
    }
    if (gone.state) got.state = gone.state;
  }
  // **A SAVE CLOSES THE FORM AND GOES BACK TO THE LIST**. The entry it wrote is IN that list, and WHICHEVER
  // entry runs is still marked - the save moved the default only if it was adding one (see movesDefault), so
  // an edit leaves the mark exactly where it was and this draw shows that.
  settingsSet({ provFormOpen: false });
  // THE FORM'S LINE GOES WITH THE FORM, and the answer a save has to give is the LIST'S: what was written,
  // and what that left running. That is why #provmsg is outside the form (shared/settings_view.ts).
  provCheckReset();
  // AND THE ROW IT WROTE IS MARKED, on the one draw that follows. A save that closes the form and changes
  // nothing visible is a save nobody can tell from one that never happened.
  settingsSet({ provJustSaved: name });
  if (got.state) drawProvider(got.state);
  else provApplyView();
  // **WHAT WAS SAVED IS NAMED FIRST, AND THE ANSWER SAYS WHOSE IT IS.** 'Did my press work' is the question
  // this line exists for, and a line leading with 'verified' about a model it does not name answers a
  // different one. Then what that left RUNNING, because 'did pressing this change the model I run
  // on' is the other half and an EDIT says the opposite in the same breath.
  // A RENAME IS TWO WRITES - the new entry, then the removal of the old one - and the line says both, because
  // 'x is gone' is the half a person has to be able to see.
  var saved = renamed ? "saved " + name + ", and removed " + renamed : "saved " + name;
  // **WHAT A NEW SESSION RUNS ON IS THE STATE'S ANSWER, NOT THE CHECK'S** (Xiaohu, 2026-10-21). This half used
  // to read `got.spec`, which was only ever right because the save's last call verified the DEFAULT - one field
  // doing two jobs. The call is now about the ENTRY THIS SAVE WROTE (provider_api.ts `save`), so reading it
  // here would say 'saved beta — new sessions still run on beta' under a machine that runs alpha: the same
  // lie, moved to the other half of the sentence. `got.state.running` is the resolver's own answer, so each
  // half is about what it says it is about. No state (an older loombot, a rig) means no claim about what runs.
  var live = got.state && got.state.running ? got.state.running.spec : null;
  var runs = live
    ? (movesDefault ? " — new sessions run on " + live : " — new sessions still run on " + live)
    : "";
  // **AND THE LIVE CALL A SAVE ENDS WITH CHECKS THE ENTRY IT JUST WROTE** - the same rule the verify button got
  // on 2026-10-16, one route over - so the word belongs to the entry named first, and `got.spec` is that entry's
  // spec. THE ATTRIBUTION STAYS for an answer that is NOT about it: an older loombot, whose save still ends on
  // the file's default, must not have this entry credited with that one's words - which is exactly what it
  // used to do, and what a person read as 'beta answered'.
  // A rig's answer may carry no spec at all - then there is nothing to attribute the answer to but the entry
  // just saved, which is what the line says.
  var aboutThis = got.spec ? got.spec.indexOf(name + ":") === 0 : true;
  var word = aboutThis
    ? provSaid(got)
    : (got.status === "verified"
      ? "and that one answered" + (got.said ? ": " + got.said : "")
      : "and that one did not answer: " + (got.reason || "no answer"));
  provNote("provmsg", saved + runs + " — " + word, got.status !== "verified");
}
/** THE VERIFY BUTTON: the same minimal live call a save ends with, on its own - and for bedrock, the chain
 *  check, which is what 'does this work' means for the one protocol with nothing to type.
 *
 *  **IT VERIFIES WHAT THE FORM SHOWS, WHICH IS WHAT ITS PLACEMENT PROMISES** (Xiaohu, 2026-10-16: the button
 *  reported on the DEFAULT model while sitting in a form open on some other entry). The fields travel exactly
 *  as a save sends them, because a save is what the form is FOR: a draft nobody has saved is checked as typed,
 *  an edit is checked as edited, and a row's 'edit' checks THAT row. The server overlays them on the entry the
 *  name box addresses, and writes nothing - a check is not a save, and the config on disk is untouched by it.
 */
async function provVerify() {
  // **THE PRESS TAKES A NUMBER, AND THE ANSWER MUST COME BACK ON IT.** The bump tells every answer already in
  // flight that its editor is not the current one - the previous editor's above all - so the result of a check
  // of A can never be drawn in B's editor, which is the report this whole change exists for. The answer is
  // drawn into #provcheck, INSIDE the form: it goes when the form goes, without anybody having to remember to
  // clear it (shared/settings_view.ts says the same thing beside the element).
  var tick = ++settingsState.provCheckTick;
  provNote("provcheck", "verifying…", false);
  // null says this call reports its OWN failures: 'loombot did not answer' is only true of the editor that is
  // still on screen, so it is said below, behind the guard, rather than inside provPost.
  var got = await provPost("/apis/provider/verify", {
    name: provValue("provname"),
    protocol: settingsState.provProtocol,
    model: provValue("provmodel"),
    baseUrl: provValue("provurl"),
    // A KEY TYPED BUT NOT YET SAVED IS NOT IN THE PII LIST, so the check is made against the NAME alone -
    // and an UNTOUCHED row sends what the entry already said, so a check changes no name either.
    keyEntry: provKeyForSave().name,
  }, null);
  // THE EDITOR THAT ASKED IS GONE (or somebody has pressed again since): this answer belongs to nobody, and
  // showing it is precisely the leak - so it is DROPPED here, before it can touch a single element.
  if (tick !== settingsState.provCheckTick) return;
  if (!got) {
    provNote("provcheck", "loombot did not answer", true);
    return;
  }
  var lines = got.lines && got.lines.length ? " — " + got.lines.join(" ") : "";
  // **WHICH MODEL ANSWERED IS PART OF THE ANSWER.** The spec the server verified is drawn beside the word,
  // because a result attributed to the wrong entry is exactly what went wrong here: the label is what lets a
  // person read what was checked instead of what they assumed, and it comes from the server rather than from
  // these boxes, so it says what was called and not what was typed.
  var which = got.spec ? " (" + got.spec + ")" : "";
  provNote(
    "provcheck",
    got.status === "verified"
      ? "verified" + which + (got.said ? " — the model answered: " + got.said : lines)
      : "not verified" + which + ": " + (got.reason || "no answer") + lines,
    got.status !== "verified",
  );
  if (got.state) drawProvider(got.state);
}
/**
 * THE PAGE'S OWN LOAD, once: paint the answer the server embedded, then confirm it against the server.
 *
 * NOT ON A CLOCK, unlike the session list -- that one is re-read when loombot says it moved. The
 * configuration is not something that changes under you, and the one thing that changes it is a save on
 * THIS page, which redraws from its own answer.
 */
function provLoad() {
  if (!providerBoot) {
    // **A PAGE WITH NO EMBEDDED STATE HAS NOTHING TO REPORT, AND NOTHING TO ASK.** `PROVIDER_BOOT` is written
    // into the document by LOOMBOT (`loombot/page_boot.ts` -> `page_assets.ts` `servedPage`) for EVERY page it
    // serves, so an empty hole here means this machine has no provider configured rather than that nobody
    // filled it in. It USED to mean nobody had: the edge served this same sketch with the hole empty and the
    // page asked the machine for `GET /apis/provider` as soon as a worker carried it, because a root-absolute
    // /apis/provider is the RELAY's 404 until then (`Xiaohu, 2026-10-15`; the control said 'add model' on a
    // machine that HAS a model, and nothing ever asked). That page is RETIRED (2026-10-17): the edge serves a
    // document of its own (`loom-hq/apps/loom-relay/remote.ts` `CLIENT_PAGE_PATH`) and `whenCarried` is a no-op
    // in the LOCAL platform (`client/platform.js`; the file it replaced, `client/remote.local.js`, went on
    // 2026-10-17). The call below stays because it is the one place a
    // carried page refreshed itself, and it is the shape the code has to keep if one ever is again.
    whenCarried(provRefresh);
    return;
  }
  drawProvider(providerBoot);
  // **THE FIRST RUN IS NOTHING THIS SCRIPT DOES ANY MORE** (card t20261022-t20261023-024629-d583). It used
  // to NAVIGATE: an answer with no saved entry and nothing resolving is a machine that cannot start a
  // session, so the page sent the browser to /settings - which was a page then, and is THIS document now,
  // served already OPEN from this same state (`provider_api.ts` `NO_MODEL_YET` -> `loombot/page_assets.ts`
  // `servedPage` -> `shared/settings_view.ts` `VIEW_STATE_SLOT`). The empty state is therefore the first
  // picture even with this file not running, and a script that navigated would be a second, racing answer
  // to a question the document has already settled.
  //
  // AND NO CONFIRMING READ HERE EITHER: the settings address used to be a page, and a page re-read the model
  // on load because it was born with the state the server had. The sheet does that on every OPEN
  // (`settingsOpenNow`), including the one a settings address causes at load - so a read here would be the
  // same read twice.
}
/**
 * THE SAME QUESTION ASKED AGAIN, from /settings: that page carries the state the server had when it was
 * SERVED, and a tab left open across a save in another one would otherwise show the model it was born with.
 *
 * A FAILURE SAYS NOTHING: the value on screen came from the server and is still the best answer available,
 * and emptying the form would say less rather than more.
 */
function provRefresh() {
  authedFetch("/apis/provider").then(function (res) {
    if (res === null) return null;
    return res.json();
  }).then(function (state) {
    if (state) drawProvider(state);
  }).catch(function () {
    /* see above */
  });
}
/**
 * ==================================================================================================
 * THE PHONE'S SCRIPT IS GONE (2026-10-05), and this is where it was.
 *
 * It was the desktop half of pairing: 'show a code' POSTed /pair and drew what came back -- the server's
 * QR SVG, the digits and the address. The 2026-10-05 deletion (d679ecb) took POST /pair away with the
 * rest of the server half (a code is minted on loombot's own terminal now, pair_code.ts, and NO route
 * shows one), so the fetch made here could only ever be answered with a refusal: the success half was
 * unreachable code.
 *
 * WHY THIS NOTE OUTLIVES THE CODE, at length: that success half held the ONE MARKUP SINK on this page --
 * the QR div, handed the svg field of the response as markup -- and it was NOT exemptible. That svg was
 * the BODY OF A RESPONSE and not a literal of ours, so an outside byte could reach the sink; and a
 * deleted endpoint makes a sink UNREACHABLE, never SAFE, because nothing at the sink can tell a route
 * that was deleted from one somebody puts back. Two tests scan this script for that kind of assignment,
 * and they were right to refuse it.
 *
 * THE RULE FOR WHATEVER REPLACES IT: a drawing that arrives as a string gets built as NODES --
 * document.createElementNS plus textContent for the SVG case -- and never parsed as markup. The
 * the settings page's half went with it in the same sweep: #pairbtn, #pairbox, #pairmsg and their rules
 * (#pairbox, .pairqr, .paircode, and #pairbtn in the offers' selector) are DELETED - a control for a route
 * that is gone is a lie on screen, and half a feature is worse than none. **AND THE PHONE'S SECTION WENT
 * AFTER THEM** (2026-10-05): it had come down to one paragraph saying the code is printed in the terminal,
 * and the pairing page now says that itself and re-prints the live code on request - so the section, its
 * words and the /settings/phone name it had are all gone rather than left standing as a second address.
 * ==================================================================================================
 */
var provButton = document.getElementById("provbtn");
keepFocus(provButton);
// NO CLICK HANDLER ON THE CONTROL: it is an ANCHOR to /settings, so the browser does the navigating and
// cmd-click, middle-click and 'copy link address' all work. There is nothing to do first.
// **AND THERE IS NO `#provsave` ANY MORE, SO THERE IS NO PRESS TO BIND** (2026-11-28, `68fc187`): the settings
// page's sheet and its action buttons went with the one card, whose own action control is built by `dialogBuild`
// and answered by `dialogPress`. What stood here was a handler behind `if (provSaveButton)` for an element no page
// serves any more - dead, and one of the two references it left behind to the `sheetPress` deleted with the sheet.
var provAddButton = document.getElementById("provadd");
keepFocus(provAddButton);
// (the in-place reveal was withdrawn on 2026-11-26 in favour of a modal, so there is nothing here to hide a row with:
// the form will be a dialog and the row under it stays where it is.)
if (provAddButton) {
  provAddButton.onclick = function () {
    provStartAdd();
  };
}
// THE OTHER END OF THE FORM: cancel is the way OUT of a draft, and it is a BUTTON rather than only a key
// because a phone has no Escape. It cannot touch the file (provCancel sends nothing) and it is drawn only
// when there is a list to go back to.
// (`#provcancel` went with the sheet in the same commit: the card's TWO controls are its own, built by
// `dialogBuild`, and cancel there is `dialogCancel` with this form's own put-back as what it runs - so the page
// wires no cancel of its own, and a lookup of an id nothing serves is not a binding.)
// AND ESC IS THE DESKTOP'S HALF OF THE SAME THING - registered as a LAYER at the end of this script, not as a
// listener here. Escape is decided in ONE place (escLayers), and this form ranks UNDER the drawer and under
// the endpoint menu. A per-form check would be the bug the stack replaced: one key, two listeners, two files,
// and no order between them except the order they happened to be added in.
// EVERY FIELD A PROTOCOL WOULD CLEAR IS WATCHED, once, here: that flag is the whole of 'untouched follows
// the protocol' - without it a protocol button could not clear a field nobody had typed in.
for (var provWatchIndex = 0; provWatchIndex < PROV_PROTOCOL_FIELDS.length; provWatchIndex++) {
  provWatchField(PROV_PROTOCOL_FIELDS[provWatchIndex]);
}
// **THE KEY ROW'S OWN TWO LISTENERS**: the select is a LIST OF WHAT THIS MACHINE HAS,
// so picking 'add new…' is what shows the name box, and the name box starts from the protocol's own default
// name when it is empty - the same default choosing a service fills in. The name box redraws the state line.
var provKeySelect = document.getElementById("provenv");
if (provKeySelect) {
  provKeySelect.onchange = function () {
    settingsState.provTouched.provenv = true;
    var picked = provKeyPicked();
    if (picked.isNew && !provValue("provkeyname")) {
      provSet("provkeyname", provProtocolInfo(settingsState.provProtocol).keyEntry || "");
    }
    provKeyMode();
  };
}
var provKeyNameBox = document.getElementById("provkeyname");
if (provKeyNameBox) {
  provKeyNameBox.oninput = function () {
    settingsState.provTouched.provenv = true;
    provKeyMode();
  };
}
// **THE ENDPOINT BOX IS WATCHED TWICE OVER TOO**, for the same reason as the model box below: 'typed in' is
// what keeps a protocol press off it, and a value the server SUGGESTED carries the key variable that goes
// with it (provServiceChosen) - the coupling, expressed once. **AND IT OPENS ITS OWN MENU** - on typing and
// on focus, which is what a box carrying presets is for - while the CARET STAYS IN THE BOX (the rows never
// take it; provUrlKey says what the keys do).
var provUrlBox = document.getElementById("provurl");
if (provUrlBox) {
  provUrlBox.oninput = function () {
    settingsState.provTouched.provurl = true;
    provServiceChosen();
    provMenuOpen();
  };
  provUrlBox.onfocus = function () {
    provMenuOpen();
  };
  provUrlBox.onkeydown = provUrlKey;
}
// AND A PRESS ANYWHERE ELSE CLOSES IT, by the panel's own click-away walk and stopped at the box and the
// menu: a suggestion list still up while somebody has moved on to the next field is covering the field they
// moved to (which is exactly what the native popup did - see the menu's note above).
document.addEventListener("click", function (e) {
  if (!provMenuShown()) return;
  var menu = document.getElementById("provservicemenu");
  var box = document.getElementById("provurl");
  for (var n = e.target; n; n = n.parentNode) {
    if (n === menu || n === box) return;
  }
  provMenuClose();
});
// **THE MODEL BOX IS WATCHED TWICE OVER**, and this REPLACES the plain watch the loop above just installed on
// it: one handler, two jobs - 'typed in' is still what keeps a protocol change off the box, and the model
// id is
// what a NEW entry is named after (provNameFromModel). The name box itself is watched the ordinary way: what
// is typed in it is the person's own, and provNameFromModel never writes over it again.
var provModelBox = document.getElementById("provmodel");
if (provModelBox) {
  provModelBox.oninput = function () {
    settingsState.provTouched.provmodel = true;
    provNameFromModel();
  };
}
var provNameBox = document.getElementById("provname");
if (provNameBox) {
  provNameBox.oninput = function () {
    settingsState.provTouched.provname = true;
  };
}
// **THE CHATGPT BLOCK'S ONE PRESS** (2026-11-06), bound like every other verb in this form. It is bound ONCE
// at load and the button is SHOWN or HIDDEN by the state (`provCodexDraw`), so a press that is not drawn
// cannot fire - which is the page half of the route's single-flight.
var provCodexButton = document.getElementById("provcodexgo");
keepFocus(provCodexButton);
if (provCodexButton) {
  provCodexButton.onclick = function () {
    void provCodexStart();
  };
}
var provVerifyButton = document.getElementById("provverify");
keepFocus(provVerifyButton);
if (provVerifyButton) {
  provVerifyButton.onclick = function () {
    void provVerify();
  };
}
if (LOOM_DEV_ONLY) daemonBind();
provLoad();

// ---------------------------------------------------------------------------------------------------
// THE SETTINGS PAGE, AND IT IS THE SCREEN WHILE IT IS UP (the owner, 2026-11-24; full screen since 2026-11-25).
//
// **THE SETTINGS PAGE IS A VIEW OF THE APP, AND THIS IS WHAT SHOWS IT** (the owner, 2026-11-25). `#settingspage` is
// a TOP-LEVEL element - `shared/web_page_html.ts` inserts it outside `#panel`, last in the body - and
// `shared/web_panel_css.ts` fixes it to the viewport, so pressing `Settings` gives the page the whole screen and the
// drawer CLOSES behind it. The bar's `close` puts it away and the conversation is what is left: the drawer stays closed,
// because a person who has just left a full-screen page wants the session, not the list they pressed the row in.
// THE FIRST VERSION WAS ONE PRESS CHEAPER AND WRONG: the page was a sibling of `#panelroot` INSIDE the drawer, so
// every block, form and device sat in a 300-px column on a phone - "这太挤了,不是我的意思" - and that is the whole of
// why this is a view with an address rather than a swap inside the sidebar.
//
// WHAT THIS REPLACED. Settings used to be a SHEET - `#settingsview`, a `viewscrim` fixed over the whole document,
// with its own header and its own close button, and a top level of rows that each went somewhere: the model row
// jumped down the card, and the row beside it walked the reader off to a page of its own at `/pii`. Two levels for
// two settings, and the second level was a document load.
//
// THE ADDRESS IS STILL THE STATE, so a press is a move the BROWSER makes and not a handler of ours: the door is an
// anchor to `#settings`, this file rewrites its href from `/settings` to that fragment, and the same document is
// served at `/settings` (`loombot/routes.ts` `page()`), which is why `settingsWanted` reads both. The page's back
// control drops the fragment with a `pushState`, so the address and the screen cannot disagree in either direction
// - and a settings ADDRESS, where there is no fragment to drop, is answered by pushing the app's own address (a
// pushState, never a navigation: a document load puts the conversation back at the top).
const settingsPageEl = document.getElementById("settingspage");
const panelEl = document.getElementById("panel");
// WHETHER THIS PAGE IS ON THE SETTINGS PLACE, WHICH **BOTH** HOMES SPELL TWICE (cards t20261020-020225-e8ee and
// t20261022-t20261023-024629-d583). ANY fragment that begins with `#settings` is the place, so a summary that
// begins with those nine characters is the one way this can be wrong (there is no such id in this document).
// (AN UNDEFINED hash IS A LOCATION THAT HAS NONE - the rigs build their own - and it is not the settings place.)
function settingsWanted() {
  var hash = location.hash || "";
  if (hash.indexOf("#settings") === 0) return true;
  // ONE RULE FOR THE ADDRESS, NOT TWO: `provOnSettings` is this page's own reading of "this address is the settings
  // place" (`pagePath` takes the edge's `/server/<id>` prefix off first), and it is the same word the fragment is
  // spelled from - so a build that answered `/settings` with a different document could not quietly disagree with
  // this one about what the address means.
  return provOnSettings();
}
/**
 * WHETHER THE SETTINGS PAGE IS SHOWING - and it is the SCREEN while it is, so the drawer goes with it.
 *
 * THREE THINGS MOVE TOGETHER, and each is the page's own claim: `#settingspage` is shown, `#panel` is HIDDEN (not
 * merely covered - the drawer's links would still take a tab, and on a desktop the sidebar would stand beside a
 * page that is meant to be the whole screen), and the phone's drawer is CLOSED, so the state a person returns to
 * is the session view and not a list they did not ask for. `#panel[hidden]` is named in
 * `shared/web_panel_css.ts` for the reason every such element is: the drawer's own display rules outrank the user
 * agent's `[hidden]` one.
 *
 * WHAT AN OPEN ASKS FOR, and each of the three is a read this page would otherwise do at load for nobody: the model
 * (the tab may be older than a save made in another one), the sensitive list (a value may have been added from the
 * terminal since), the devices and the traces switch (both are the machine's facts, both are `null` on the edge's
 * build, and neither is worth a fetch on every session page).
 */
function settingsShow(on) {
  if (settingsPageEl) settingsPageEl.hidden = !on;
  if (panelEl) panelEl.hidden = !!on;
  // **AND THE APP BAR'S ACTION SLOT CHANGES WITH THE VIEW** (the owner, 2026-11-25): one bar, one slot, and this
  // attribute is the whole switch - SHELL_CSS shows the close control in it while this page is up, and the apps
  // control when it is not. DELETED rather than set to "session": there are two views and one attribute, so the
  // session view is the ABSENCE of it and no third state can be spelled by accident.
  if (document.body) {
    if (on) document.body.dataset.view = "settings";
    else delete document.body.dataset.view;
  }
  if (!on) {
    // **AND THE CARD GOES WITH THE PAGE** (2026-11-27): the sheet is the page's own last element now - a sibling of
    // #settingspage in the body, so that its fixed box is the viewport's and nothing about the page can shift it - so
    // leaving the page has to put the card away with it.
    dialogClose();
    // AND THE DOOR'S MARK COMES OFF WITH THE PLACE. A press on any drawer link marks it .current - the dim "the page
    // you are on" style (closesDrawer) - and that was written for a link that LEAVES the page, where the arriving
    // document is what takes the mark back. This door leaves nothing: it opens a page in place, and coming back
    // arrives nowhere, so nothing else ever removes the mark - measured in a real browser (card
    // t20261024-110104-aa28): after one open and a back, the door still wore 'open current', dim at opacity .55 with
    // pointer-events:none, and every later press on it hit the early return instead of the door.
    if (settingsDoor) settingsDoor.classList.remove("current");
    return;
  }
  setDrawer(false);
  // **THE PAGE'S OWN FORM FOLLOWS THE PAGE UP** (2026-11-27): a machine with nothing configured lands on its card,
  // because the page it belongs to is now the screen.
  provApplyView();
  provRefresh();
  piiRefresh();
  if (settingsState.consentWhenOpen) settingsState.consentWhenOpen();
  if (settingsState.devWhenOpen) settingsState.devWhenOpen();
}
/** The bar's close control: back to the session view, and the address with it. */
function settingsBack() {
  if (provOnSettings()) {
    // A SETTINGS ADDRESS: leaving it is an address change and NOT a navigation (2026-10-24, and it was right the
    // first time). A document load puts the conversation back at the top and redraws this page from bytes that on
    // the edge carry no model state, which is what Xiaohu reported twice; `ac2b5f2` made a session switch a
    // pushState that keeps the log exactly where it is, and this is the same mechanism.
    history.pushState(null, "", platform.appAddress(deviceMount()));
  } else if (settingsWanted()) {
    // THE FRAGMENT GOES BY A MOVE THAT MOVES NOTHING ELSE. `location.hash = ""` is a fragment navigation, and the
    // indicated part of an EMPTY fragment is the TOP of the document: on a session page scrolled to y=285 of 713,
    // one press took the conversation to y=0 with no document load (measured in Chrome, card
    // t20261024-110104-aa28). A pushState moves the address and moves nothing else - and fires no hashchange,
    // which is why the page is swapped here by hand.
    history.pushState(null, "", location.pathname + location.search);
  }
  settingsShow(false);
}
function settingsFromAddress() {
  settingsShow(settingsWanted());
}
addEventListener("hashchange", settingsFromAddress);
// AND THE BACK BUTTON TOO, now that leaving a settings address pushes an entry rather than navigating: without this,
// Back would land on `/settings` and leave the drawer's own page showing - an address that says one thing and a page
// that shows another. `popstate` is also how `switchTo` hears a session move, so this joins a listener.
addEventListener("popstate", settingsFromAddress);
// THE DOOR'S ADDRESS, SET ONCE, ON BOTH HOMES: the markup ITSELF draws the `#settings` FRAGMENT since 2026-12-07
// (card t20261207-152717-c152), and this line sets the same attribute, so a build that has not caught up and a
// script that has cannot disagree about it - a press stays on this page, with no navigation and no socket dropped.
const settingsDoor = document.getElementById("provbtn");
if (settingsDoor) settingsDoor.setAttribute("href", "#settings");
// **THE WAY OUT IS THE BAR'S ACTION, NOT A CONTROL THIS PAGE DRAWS** (the owner, 2026-11-25): the close control
// lives in #top's slot (shared/web_page_html.ts), is shown by the one attribute above, and does exactly what the
// page's own back control did - the same handler, the same pushState, the same absence of a document load.
const settingsCloseBtn = document.getElementById("settingsclose");
if (settingsCloseBtn) {
  keepFocus(settingsCloseBtn);
  settingsCloseBtn.onclick = function () {
    settingsBack();
  };
}

// **THE ACCOUNT ROW'S PRESS, AND THE ANSWER IT OWES ON THE SPOT** (owner's decision, 2026-11-24). The row is
// ONE control (`shared/account_line.ts` `accountBlock`) and the server draws it in the state the machine is
// in. **AND ITS WORD IS ONE NAME IN BOTH STATES** (the owner, 2026-11-28): `Remote access`, with the state in
// the phone's ink and `aria-pressed`, because the row is a THING and not an action. THE TWO STATES A SERVER
// CANNOT KNOW are this function's, because they are about a press that is in flight - `enabling…` while it is
// being asked (an ACTION, so lower case: the one place on this row a verb is right), and one line under the row
// when the asking came to nothing, at which point the words go back to the row's own name. Nothing here decides
// what a machine is: the working row is READ BACK from the server's own document (`acctComesUp`), so the row a
// person ends on is the one the daemon would have served them, and no second copy of that judgement can drift.
//
// WHY A PRESS IS INTERCEPTED AT ALL, when the row is a plain form: without it a person presses a control that
// looks dead and presses it again, and a dial is not a fact they can see. The two presses are answered
// differently because they ARE different:
//
// THE TOKEN IS ON THE FORM, beside the action it belongs to (`data-press`), not on the button: what a press IS
// and where it posts are one fact, and the row's own markup says both (`shared/account_line.ts` `press`).
//
//   data-press="bind"  A NAVIGATION, and not a fetch. A machine with no account is sent to the account page with
//                      a device code prefilled in the address, which is another origin: a fetch cannot carry a
//                      person there. So the default action stands, and what this does is disable the button
//                      before the browser leaves - a second press while the first navigation is in flight would
//                      ask the account service for a SECOND code, and two codes become two device rows for one
//                      machine.
//   data-press="dial"  fetched, because the answer is on this machine: the press starts the dial, and the row
//                      must then tell the truth about a link that comes up a moment later (`acctComesUp`).
//   data-press="unbind"  THE ONE THAT ASKS FIRST. It takes access away, so the submit is stopped and the page's
//                      own card goes up in front of it (`acctConfirm`); the card's action submits this same form,
//                      so a person sends the POST they answered and the server is still the thing that acts. A
//                      load with no script reads no token: the form posts itself, exactly as before.
//
// AND A FAILED PRESS SAYS SO ONCE, THEN CLEARS ON THE NEXT PRESS (`acctRest`/`acctErr`): a control that
// swallowed a press and said nothing is how a button dies.
/** HOW LONG `enabling…` MAY STAND before the press is called failed, and how often the machine is asked. */
const ACCT_WAIT_MS = 15000;
const ACCT_STEP_MS = 700;

/** The button's words, which is the half a person reads - the phone beside them is sized and inked by the row. */
function acctLabel(btn, text) {
  const label = btn.querySelector(".acctlabel");
  if (label) label.textContent = text;
}

/** THE ONE LINE UNDER THE ROW: said once, and cleared by the next press. */
function acctErr(said) {
  const line = document.getElementById("accterr");
  if (line) line.hidden = !said;
}

/** THE PRESS'S OWN ANSWER, BEFORE ANYTHING IS ASKED OF THE MACHINE: the words change and the button stops. */
function acctBusy(btn) {
  const label = btn.querySelector(".acctlabel");
  if (label) btn.dataset.was = label.textContent;
  acctLabel(btn, ENABLING_LABEL);
  btn.disabled = true;
}

/** BACK TO THE PRESS THIS STATE OWES, with the one line that says it did not come off. */
function acctRest(btn) {
  btn.disabled = false;
  if (btn.dataset.was) acctLabel(btn, btn.dataset.was);
  acctErr(true);
}

function acctPause(ms) {
  return new Promise(function (done) {
    setTimeout(done, ms);
  });
}

/**
 * **TAKE THE SERVED ROW'S ANSWER INTO THIS ONE, FIELD BY FIELD.**
 *
 * NOT ITS MARKUP: nothing on this page assembles markup out of a string - the rule `tests/web_test.ts` holds
 * over this file, because one `innerHTML` where model output is rendered is an injection - and nothing here
 * needs to. The two resting states are the same elements with FIVE facts different, and every one of them is
 * READ OFF what the daemon just served (`acctComesUp`): the ink, `aria-pressed` (the state said beside the name -
 * the label is ONE name in both, `shared/account_line.ts`), the state the script asks about, and the address the
 * press posts to. So the row a person ends on is the daemon's answer, and this file still cannot write a word of
 * its own into it.
 */
function acctTake(btn, served) {
  const fresh = served.querySelector("#acctbtn");
  const label = served.querySelector(".acctlabel");
  const icon = served.querySelector(".accticon");
  const mine = btn.querySelector(".accticon");
  if (!fresh || !label || !icon || !mine || !btn.form || !fresh.form) return;
  btn.disabled = false;
  delete btn.form.dataset.press;
  btn.dataset.state = fresh.dataset.state;
  // THE STATE SAID BESIDE THE NAME, copied like the ink: the words do not change any more, so a row that repainted
  // its ink and kept `aria-pressed="false"` would tell a screen reader the opposite of what the colour says.
  btn.setAttribute("aria-pressed", fresh.getAttribute("aria-pressed") || "false");
  btn.form.setAttribute("action", fresh.form.getAttribute("action"));
  acctLabel(btn, label.textContent);
  mine.setAttribute("style", icon.getAttribute("style") || "");
  acctErr(false);
}

/**
 * ASK THE MACHINE FOR ITS OWN ROW UNTIL IT SAYS THE LINK IS WORKING, and answer whether it did.
 *
 * IT ASKS FOR THE DOCUMENT AND TAKES THE ROW OUT OF IT, rather than re-deriving "working" from
 * `GET /apis/server`: `working` is one judgement (`shared/account_line.ts` says what it means) and a second
 * derivation here is a second answer that can disagree with the one a reload would draw.
 *
 * THE WAIT IS BOUNDED, and that is the half that keeps the button alive: a link that will never come up must
 * end in the row's own name (`Remote access`) and a sentence, not in `enabling…` for ever.
 */
async function acctComesUp(btn) {
  const until = Date.now() + ACCT_WAIT_MS;
  for (;;) {
    // THIS RE-READ IS A POLL, AND WHY NO EVENT REPLACES IT YET (2026-12-20): the link's state is the relay link's
    // (`loombot/relay.ts`), and nothing reports its change to a page - the panel socket carries no frame for it, and
    // the row is server-rendered markup this page reads back. Replacing this needs a link-state frame on that socket.
    await acctPause(ACCT_STEP_MS);
    let served = null;
    try {
      const res = await fetch("/", { cache: "no-store", credentials: "same-origin" });
      if (res.ok) {
        served = new DOMParser().parseFromString(await res.text(), "text/html")
          .getElementById("account");
      }
    } catch {
      // THE MACHINE IS BUSY DIALING, or the request lost a race with the page: the next ask is the answer.
    }
    const fresh = served ? served.querySelector("#acctbtn") : null;
    if (fresh && fresh.dataset.state === "working") {
      acctTake(btn, served);
      return true;
    }
    if (Date.now() > until) return false;
  }
}

/**
 * **"DISABLE REMOTE ACCESS" IS ASKED, NOT DONE** (the owner, 2026-11-28: 加上确认). The row is a plain form POST
 * to `/apis/account/unbind` (`shared/account_line.ts`), and that is right: with no script the press still works.
 * But a press that turns remote access off takes away something nobody sees until it is gone - the phone holding
 * this machine drops in the same second, and nothing on the page undoes it. So the script stops the submit and
 * puts THE PAGE'S OWN CARD in front of it (`dialogConfirm`, which is `dialogOpen`: no second markup, and no
 * `confirm()`): what is lost in one sentence, `cancel`, and the action in the page's red box.
 *
 * TWO THINGS THIS DELIBERATELY DOES NOT DO:
 *
 *   * IT DOES NOT BECOME THE THING THAT ACTS. The card's action SUBMITS THE ROW'S OWN FORM, so the request is the
 *     same POST a script-less page makes, to the same route - and the daemon's 303 to `/` is the answer a person
 *     reads, where the row comes back as the enable press off the server - SAME NAME (`Remote access`), grey ink,
 *     `aria-pressed="false"` - rather than off a word written here.
 *   * IT DOES NOT PRESS FOR THEM ON A KEYBOARD. A confirm puts the caret on the way OUT (`dialogFocus`), so the
 *     Enter that opened the card cannot be the answer to it.
 *
 * THE ACTION'S PROMISE NEVER SETTLES, and that is the honest answer: the page is leaving. Both of the card's
 * controls stay disabled from the press until the new document arrives, which is what stops a second POST.
 */
function acctConfirm(form) {
  dialogConfirm({
    title: UNBIND_TITLE,
    label: UNBIND_LABEL,
    loss: UNBIND_LOSS,
    act: function () {
      form.submit();
      return new Promise(function () {});
    },
  });
}

/** ONE PRESS OF THE ROW. */
async function acctPress(event, form, btn) {
  const act = form.dataset.press;
  // THE DEFAULT ACTION IS KEPT FOR A BIND and stopped for a dial, so this runs BEFORE the first await: a
  // `preventDefault` a microtask late is a navigation nobody can stop.
  if (act === "dial") event.preventDefault();
  // AND THE PRESS THAT TAKES ACCESS AWAY SENDS NOTHING YET: the form is the card's to submit (`acctConfirm`), so
  // what leaves this page is the press a person answered.
  if (act === PRESS_UNBIND) {
    event.preventDefault();
    acctConfirm(form);
    return;
  }
  acctErr(false);
  acctBusy(btn);
  if (act === "bind") return;
  let answered = false;
  try {
    const res = await fetch(form.getAttribute("action"), {
      method: "POST",
      credentials: "same-origin",
    });
    answered = res.ok;
  } catch {
    answered = false;
  }
  if (!answered || !(await acctComesUp(btn))) acctRest(btn);
}

// DELEGATED, because the row is REPLACED with the server's own markup when a press comes off (`acctComesUp`):
// a listener bound to the button would be thrown away with the button it was bound to.
document.addEventListener("submit", function (e) {
  const form = e.target;
  if (!form || form.id !== "acctline" || !form.dataset.press) return;
  const btn = document.getElementById("acctbtn");
  if (!btn) return;
  acctPress(e, form, btn);
});

// **THE PHONE'S ACCOUNT ROW** (shared/account_line.ts phoneRow; the owner, 2026-11-26): the account's ADDRESS, and the
// word `account` until one is known. Two things it is not, and both were DELETED rather than drawn:
//
//   * NO DOT. It was the reachability, painted from `whenCarried` - the moment the link to the machine FIRST
//     answered - so mid-conversation it read GREY while the person was using the machine (the owner, 2026-11-27).
//     On a phone the page arriving IS the proof that the machine can be reached, so no state is computed here at
//     all: no mark, no aria-label, no `whenCarried`/`onSaid` subscription behind this row.
//   * NO SLOT. The address used to arrive as a hole the edge filled per request, and the edge cannot - it holds no
//     session - so the hole always shipped empty. The phone ASKS for it instead: `GET /apis/servers` answers
//     `account_email`, and the ask goes to THIS DOCUMENT'S OWN ORIGIN FIRST (`ask` below), because that is the origin
//     the person is on, the origin the servers page is on - `https://relay.loombot.ai/` answers `<title>Your servers -
//     loom</title>` - and the only one that costs no CORS at all.
//
// AN ANSWER THAT DOES NOT COME LEAVES THE WORD: signed out, refused, offline or a CORS refusal all end the same way,
// and `account` is a row that works. On the LOCAL client `#acctmail` is absent, so this returns before asking
// anything - and the machine's own row keeps its phone icon and its colour, where the colour answers a question the
// person cannot otherwise see.
(function () {
  var mail = document.getElementById("acctmail");
  if (!mail) return;
  // **THE CELL'S WORD IS ITS TEXT, AND THE ROW'S MARK IS NOT PART OF IT** (2026-12-02). Every boxed row of the drawer
  // leads with a mark now, and this row's is an `<svg>` INSIDE `#acctmail` - so reading `textContent` off the cell
  // would read the drawing's own (empty) text beside the word, and writing it back would DELETE the drawing. The word
  // is the cell's text nodes, and both helpers below are the only two places this file touches them.
  var said = function () {
    var out = "";
    for (var i = 0; i < mail.childNodes.length; i++) {
      var n = mail.childNodes[i];
      if (n.nodeType === 3) out += n.nodeValue;
    }
    return out.trim();
  };
  var say = function (word) {
    for (var i = mail.childNodes.length - 1; i >= 0; i--) {
      if (mail.childNodes[i].nodeType === 3) mail.removeChild(mail.childNodes[i]);
    }
    mail.appendChild(document.createTextNode(word));
  };
  if (said() === "") say("account");
  // **THE MACHINE'S OWN ANSWER WINS, AND IT COSTS NO REQUEST** (2026-11-27). A document served BY the machine
  // already carries the address in this cell (`shared/account_line.ts` phoneRow, from the credential's
  // `accountEmail` - what the account service answers at bind time and repeats on every renewal), so the cell
  // reads something other than the word `account` and there is nothing left to ask. The word is what a document
  // that knows no address writes: the EDGE's build serves ONE document to every machine, and a machine whose
  // credential predates the field has none until its next renewal. Only then is the account service asked,
  // exactly as it was before - the working path, kept whole, for the reader with no machine answer to prefer.
  if (said() !== "account") return;
  // **WHERE THE ADDRESS IS ASKED: THIS DOCUMENT'S OWN ORIGIN FIRST** (the owner, 2026-11-27). The row's press now goes
  // to `/`, the servers page on the origin the phone's document is already on, and this ask follows the same rule: a
  // SAME-ORIGIN `/apis/servers` needs no CORS and no `credentials` option - a same-origin request carries the cookie
  // the page already holds, which is the whole of what such a route wants.
  //
  // MEASURED THE SAME DAY, AND IT IS WHY THE LIST HAS TWO BASES: `https://relay.loombot.ai/apis/servers` answers
  // **404** right now (`<title>404 - loom relay</title>` - the relay deletes its own `/apis/*` and proxies nothing), so
  // what actually fills this cell is still the ACCOUNT's answer, asked second and exactly as it was: cross-origin,
  // CORS-open to this page's origin with the browser's own cookie. The first ask is one small request and it is the one
  // that will start answering the day that origin serves the route; the second is what keeps the address on screen
  // until then. NOTHING ELSE CHANGES: the machine's answer still wins above, and the word is still the last word.
  // **ONE BASE, AND IT IS THE ACCOUNT'S** (2026-12-18, the owner's `1`). This asked `location.origin` first and fell
  // through to the account, on the theory that this origin might one day serve the route. It will not: the relay
  // DELETED `/apis/*` and proxies nothing (`apps/loom-relay/wrangler.toml`), so the first ask was a request to a
  // path this origin refuses - one 404 per page load in the browser's console, measured, and nothing else. The
  // account's answer is the only one that exists, so it is the only one asked.
  var at = platform.accountOrigin();
  if (at !== "" && at.replace(/\/+$/, "") !== location.origin) {
    fetch(at.replace(/\/+$/, "") + "/apis/servers", { credentials: "include" })
      .then(function (answer) {
        return answer.ok ? answer.json() : null;
      })
      .then(function (rows) {
        var to = rows && typeof rows.account_email === "string" ? rows.account_email.trim() : "";
        if (to !== "") say(to);
      })
      .catch(function () {
        // NOTHING IS SAID ABOUT A FAILURE: the word in the cell is already the honest answer, and a row reporting a
        // network failure would be telling a person about something they can do nothing with.
      });
  }
})();

// **AND NOTHING IS SAID HERE ABOUT A MACHINE THIS PAGE HAS NOT HEARD FROM** (card t20261020-020225-e8ee).
//
// Every sentence in the model section is a fact about the MACHINE - which models it has, which one is the
// default - and THE EDGE'S HOME IS STATELESS: the relay holds no model list, and a list IT put into these
// bytes would be one it invented. So there the list is read from the machine over the tunnel (`provLoad` ->
// `provRefresh` -> `GET /apis/provider`, the route this section already speaks), and until an answer
// arrives the slot holds the markup's own sentence. On the MACHINE this whole branch is dead by VALUE rather
// than by build (`PROVIDER_BOOT` is always written by `servedPage`), so there is no second build of this
// file to keep in step - which is the point of removing the define.
//
// SO THE SLOT SAYS WHAT THIS PAGE KNOWS UNTIL THEN, and says why when there is not going to be an answer,
// in the link's own words (`announce`, `client/platform.relay.js`: 'this link has no session...', 'the link
// to that machine dropped'). Nothing in either sentence is a claim about what the machine has.
//
// IT IS NOT A TIMER, AND IT ASKS NOTHING TWICE: this runs once at load, `whenCarried` fires on the LINK
// rather than on a clock, and the answer's own draw overwrites both places (`drawProvider` writes
// `#provempty` and the label). The one thing that asks again is OPENING THE VIEW, which is a press. What is
// being avoided is card a6d0's shape: a form nobody looks at twice must not cost a Worker invocation an
// hour, let alone a clock.
if (!settingsState.provState) {
  provNote(
    "provempty",
    "the model list lives on your machine, not on this relay: this page reads it from the machine " +
      "while the link is up",
    false,
  );
}
/**
 * THE SENTENCE GOES WHERE A PERSON LOOKS WHEN HE IS NOT SENT ANYWHERE (cards t20261024-002409-03ed and
 * t20261024-050844-59c9): `#provempty` lives inside the settings sheet, behind a press, while `#panelmsg` is
 * the panel's own line - the one `deleted <name>` appears on - and `#composermsg` is the line a phone actually
 * shows (`panelMsgDoor`). A refusal that keeps the page where it is has to be readable on the page it kept him
 * on, or it is a dead end with a label.
 *
 * AND IT IS `onSaid` RATHER THAN `whenCarried`, BECAUSE A REFUSAL IS THE LAST ANSWER AND NOT THE FIRST.
 * `whenCarried` is a one-shot, spent on the link's first word, and the page this matters for has been WORKING
 * for hours: subscribed that way - which is how this block was written on 2026-10-24 - a 403 four hours in
 * reached no callback at all and drew nothing, which is Xiaohu's own production case with the sentence
 * already in hand. Measured against the code the same day; `onSaid` is that channel.
 */
onSaid(function (what) {
  if (what && what.ok === false && typeof what.why === "string") {
    panelMsgDoor(what.why, what.repair, what.retry);
  } else if (what && what.ok === true && what.clear === true) {
    // THE ANSWER THAT ENDS THE ASKING TAKES THE SENTENCE DOWN (card t20261029-022715-5649). A page that says
    // "there is no machine" while it keeps asking must stop saying it when the machine is back, or the one line
    // a person reads on his phone is a lie about a page that has just recovered by itself.
    clearSaid();
  }
});

/** The two slots `panelMsgDoor` draws a sentence in, emptied and hidden again. */
function clearSaid() {
  for (var id of ["panelmsg", "composermsg"]) {
    var slot = document.getElementById(id);
    if (!slot) continue;
    slot.textContent = "";
    slot.hidden = true;
    slot.className = "";
  }
}
whenCarried(function (what) {
  // THE ANSWER WINS, ALWAYS: it is drawn by `drawProvider`, and a redraw of these words over it would be
  // this block arguing with the machine.
  if (settingsState.provState) return;
  if (what && what.ok === false) {
    provNote(
      "provempty",
      "the model list lives on your machine, not on this relay, and the link to the machine is not " +
        "up" + (typeof what.why === "string" ? ": " + what.why : ""),
      false,
    );
  }
});

// AND A PAGE THAT ARRIVED ON THE FRAGMENT OPENS THE VIEW: a pasted link, a bookmark, a reload and the
// cmd-click of the door all land here, before anything is pressed.
settingsFromAddress();
// AND THE FORM FOLLOWS THE VIEW THAT WAS JUST DECIDED: the embedded state may have drawn this page before the
// address said which view it is, and the empty machine's card is the page's, not the document's.
provApplyView();

// ---------------------------------------------------------------------------------------------------
// THE SENSITIVE VALUES: WHAT LEAVES THIS MACHINE AS A MARKER INSTEAD OF ITSELF (the owner, 2026-11-24).
//
// ONE READ, ONE ADD, ONE DELETE, AND EVERY ANSWER CARRIES THE WHOLE LIST - so the page never guesses what is left,
// and a second tab that added a value is drawn by the next read rather than by this one's memory.
//
// **NOTHING HERE IS A RULE.** `loom/pii.ts` decides whether a value is acceptable - a value at all, the
// name's alphabet, no duplicate, the groups and the length table - and computes the shapes; `loombot/pii_api.ts`
// calls it and answers with the rows. This block draws them and says what it was told. A value is not in the answer,
// so there is nothing here that could print one. **THE FORM'S BOX IS A PLAIN FIELD** (the owner, 2026-11-29): a mask
// defends against a shoulder, and it costs a typo in the one field where a typo is silent and permanent -- a value
// entered with one wrong digit never masks anything, and nothing tells the person (`shared/settings_view.ts` carries
// the reasoning beside the element). What a SAVED value shows is still only its shapes, and that rule is untouched.
//
// THE ROWS ARE DRAWN BY `textContent` AND NOT BY MARKUP, for the reason the model rows are: a name that somehow held
// a `<` is a name, not an element.
/** The sensitive list's one line: a refusal from the server, a confirmation, or nothing. */
function piiNote(text, bad) {
  // **WHERE THE TYPING IS** (2026-11-27): while the card holds the value form, a refusal belongs ABOVE ITS FIELDS -
  // a sentence under the list, one press away from the box that has to be corrected, is a sentence about a form
  // nobody can see any more. #piimsg keeps the other job it has always had: a READ of the list that could not be
  // made has no card to be said in, and that line is on the block.
  if (dialogIs("value") && text) {
    dialogSaid(text, bad);
    return;
  }
  provNote("piimsg", text, bad);
}
function piiRow(name, placeholder, shapes) {
  // **A VALUE IS A ROW LIKE EVERY OTHER ONE** (owner, 2026-12-02). It used to be its own component - `.piientry`, a
  // `.piirowmain`, a `.piihead`, a `.piishapes` and a `.rowcontent` - and it is the same four slots the model row and the
  // device row have: the title is the value's name, the content line is the marker and the shapes, and the action line
  // is `edit` at its left and `delete` at its right.
  // THE MARKER IS THE SERVER'S: it is the exact text a value is replaced with in a transcript, so the page must not
  // spell one of its own and be subtly wrong about the brackets. It leads the content line, and the shapes follow it.
  var about = document.createElement("span");
  // **A SHORT VALUE HAS NO SHAPES, SO IT HAS NO MARKER EITHER** (owner, 2026-12-20): the server sends shapes only
  // for a value it MASKS (`loom/pii.ts` `formsOf`), and a value shorter than that is stored for code to use and
  // NOT masked. The row says what is true of it instead of drawing a `[[masked …]]` marker that would never
  // appear, and the sentence is the row's own content, not a second vocabulary.
  if (shapes.length === 0) {
    about.appendChild(provBit("piishape", "not masked — too short"));
  } else {
    about.appendChild(provBit("piiplace", placeholder));
    // **THE SHAPES GO IN A BOX THAT SCROLLS SIDEWAYS** (owner, 2026-12-17). A shape is one long unbreakable run - a
    // value's own marker, sixty `#` - and drawn straight into the row it made the row, the list and the page as wide
    // as itself. The box keeps the row's width and moves the shape; `.piiscroll` in `shared/panel.css` says why.
    var strip = document.createElement("span");
    strip.className = "piiscroll";
    for (var i = 0; i < shapes.length; i++) {
      strip.appendChild(document.createTextNode(i === 0 ? " " : " "));
      strip.appendChild(provBit("piishape", shapes[i]));
    }
    about.appendChild(strip);
  }
  // **THE ROW CARRIES edit AND delete, THE SAME LEFT/RIGHT PAIR A MODEL ROW DOES** (the owner, 2026-11-27): a value is
  // edited in the card - its name, or the value itself - and until now the only way to correct one was to delete it and
  // add it again, which leaves this machine with NOTHING registered under that name for the moment between the presses.
  // **THE PRODUCT'S PRESS, NOT A CLASS THIS LIST MADE UP** (owner, 2026-12-03): `.piirowedit` was a second name for
  // the control the vocabulary already draws, so the one rule about a destructive press never reached this row.
  var edit = Button({
    children: "edit",
    attributes: {
      "data-piiedit": name,
      title: "Change " + name + ": its name, or the value itself",
    },
  });
  edit.onclick = function () {
    piiFormOpen(name);
  };
  var del = Button({
    kind: "danger",
    children: "delete",
    attributes: { "data-pii": name, title: "Remove " + name + " from this machine" },
  });
  del.onclick = function () {
    dialogConfirm({
      title: "delete " + name,
      // ONE SENTENCE, and it is the two halves a person cannot get back: the masking stops, and there is no copy.
      loss: name + " stops being masked, and the value is not kept anywhere to restore from.",
      label: "delete",
      act: function () {
        return piiWrite({ what: "delete", name: name }).then(function (got) {
          if (got && got.ok) dialogClose();
        });
      },
    });
  };
  // **THE STRIP IS Row'S** (2026-12-03): a fragment's children become the strip's children, so the
  // row's own rule draws these presses instead of a strip inside a strip.
  var acts = document.createDocumentFragment();
  acts.appendChild(edit);
  acts.appendChild(del);
  // THE KEYCHAIN ROW IS A BLOCK: its body is the registered value and its action line the presses.
  var drawn = Block({
    title: Title({ size: "row", children: name }),
    titleL: null,
    right: null,
    body: about,
    acts: acts,
    href: "",
    className: "piientry",
  });
  // THE KIND IS THE BLOCK CLASS (2026-12-04): passed as className.
  return drawn;
}
/**
 * ONE ANSWER, DRAWN: one row per registered value, and NOTHING when there is none.
 *
 * **THE EMPTY STATE IS DELETED** (the owner, 2026-11-26): `No values registered on this machine yet.` was a line of
 * prose above a form that already says what it is for, by its own label and its two placeholders - a sentence saying
 * the list is empty, when an empty list says it. A block that has nothing to show shows nothing.
 */
function piiDraw() {
  var box = document.getElementById("piilist");
  if (!box) return;
  box.textContent = "";
  var drawn = [];
  for (var i = 0; i < settingsState.piiSeen.length; i++) {
    drawn.push(
      piiRow(
        settingsState.piiSeen[i].name,
        settingsState.piiSeen[i].placeholder,
        settingsState.piiSeen[i].shapes || [],
      ),
    );
  }
  fillRowlist(box, drawn);
}
/**
 * ONE ANSWER, DRAWN: the list, and - when there is one - the line the SERVER said about it.
 *
 * **A SUCCESSFUL WRITE SAYS NOTHING, AND THAT IS THE DESIGN** (the owner, 2026-11-25). This used to add its own
 * confirmation - `saved sin`, `removed sin` - which landed above the form as a bare sentence with no label over it,
 * and read as debris to anyone who did not write it. The row appearing IS the confirmation, and it is the better
 * one: it is the value's name, its marker and its shapes, in the list, where the next read will show it anyway.
 * A REFUSAL still speaks, because a refusal that said nothing would be a press that silently did nothing - and the
 * refusals are `got.said`, the server's own words (loom/pii.ts'), not a sentence of this page's.
 */
function piiAnswered(got) {
  if (!got) return;
  if (got.rows) {
    settingsSet({ piiSeen: got.rows });
    piiDraw();
  }
  if (got.said) piiNote(got.said, got.ok === false);
}
async function piiRead() {
  var res;
  try {
    res = await authedFetch("/apis/pii");
  } catch {
    piiNote("loombot did not answer", true);
    return;
  }
  if (!res) return;
  var got = {};
  try {
    got = await res.json();
  } catch {
    got = {};
  }
  piiAnswered(got);
  return got;
}
/**
 * **THE FORM IS SHUT UNTIL ITS ACTION IS PRESSED** (the owner, 2026-11-26): add a value is a PRESS, like add a model,
 * and the fields it opens are not on the screen until it is. WHAT CLOSES IT AGAIN, and each of the three is a
 * decision: a SUCCESSFUL add (the new row is the confirmation, so there is nothing left to type), the action itself
 * pressed again (and it says so out loud, aria-expanded), and nothing else. A REFUSAL KEEPS IT OPEN, because the
 * value would otherwise have to be typed again.
 */
// **WHICH VALUE THE CARD IS EDITING, OR null FOR A NEW ONE** (the owner, 2026-11-27), held out here for the
// reason settingsState.provName is held out there: the form is redrawn and the press has to survive it. `null` and a name are
// the two cases the save reads: null adds, and a name means the answer is an EDIT of that entry.
/**
 * **THE VALUE FORM, IN THE CARD** (the owner, 2026-11-27). `add a value` opens it empty; a row's `edit` opens it
 * with the NAME filled in and the VALUE BOX EMPTY, because a saved value is never drawn again - and an empty
 * value box means "leave the value as it is" (a filled one replaces it). That asymmetry is the whole of what a
 * person has to know, and it is said by the fields themselves: the name is there to correct, the value is not.
 */
function piiFormOpen(from) {
  settingsSet({ piiEditFrom: from === undefined ? null : from });
  provSet("piiname", settingsState.piiEditFrom === null ? "" : settingsState.piiEditFrom);
  provSet("piivalue", "");
  // THE PLACEHOLDER SAYS WHAT AN EMPTY BOX MEANS: editing, an empty box keeps the saved value - so the box
  // asks for a replacement rather than for "the value itself".
  var valueBox = document.getElementById("piivalue");
  if (valueBox) {
    valueBox.placeholder = settingsState.piiEditFrom === null
      ? "the value itself"
      : "leave empty to keep the value";
  }
  var box = document.getElementById("piiagent");
  if (box) {
    var seen = null;
    if (settingsState.piiEditFrom !== null) {
      for (var i = 0; i < settingsState.piiSeen.length; i++) {
        if (settingsState.piiSeen[i].name === settingsState.piiEditFrom) {
          seen = settingsState.piiSeen[i];
        }
      }
    }
    box.checked = seen !== null && seen.agent === true;
  }
  var said = document.getElementById("piiformsaid");
  if (said) {
    said.textContent = "";
    said.hidden = true;
  }
  piiFormShow(true);
}
/** The value form's cancel: the draft goes, and the entry it was opened from is on disk exactly as it was. */
function piiCancelValue() {
  settingsSet({ piiEditFrom: null });
  provSet("piiname", "");
  provSet("piivalue", "");
  var box = document.getElementById("piiagent");
  if (box) box.checked = false;
}
/**
 * OPEN OR CLOSE THE VALUE FORM, and the aria on the action that opened it. The card is what is drawn now, so
 * "the form is open" and "the card is up in the value mode" are one fact.
 */
function piiFormShow(open) {
  if (open) {
    dialogOpen({
      kind: "value",
      title: settingsState.piiEditFrom === null
        ? "add a value"
        : "edit " + settingsState.piiEditFrom,
      body: dialogFields("value"),
      label: "save",
      run: piiAdd,
      cancel: piiCancelValue,
    });
    // THE CARET IS THE CARD'S OWN (dialogFocus): the first field the mode shows is #piiname, because #provform
    // is hidden in this mode and a hidden group's inputs are not the place to type.
    return;
  }
  if (dialogIs("value")) dialogClose();
}
async function piiWrite(body) {
  var res;
  try {
    res = await authedFetch("/apis/pii", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch {
    piiNote("loombot did not answer", true);
    return;
  }
  if (!res) return;
  var got = {};
  try {
    got = await res.json();
  } catch {
    got = {};
  }
  piiAnswered(got);
  // THE ANSWER ITSELF, so the form's own press can decide whether to close it: a save that worked is a row in the
  // list, and a refusal is a sentence that has to stay where the typing was.
  return got;
}
/** The list as it is now: called on every open of the settings page, and on the first answer that arrives. */
function piiRefresh() {
  void piiRead();
}
/** THE FORM'S ONE PRESS. The value box is emptied whether the answer was a save or a refusal: what is typed here is
 *  never shown again, and leaving it in the box would put it back on the screen of the next person who looks. */
function piiAdd() {
  var name = provValue("piiname");
  var value = provValue("piivalue");
  if (!name) {
    piiNote("a name is required: it is what the list calls this value", true);
    return null;
  }
  // **AN EMPTY VALUE BOX IS A RENAME, AND NOT AN EMPTY VALUE** (the owner, 2026-11-27): a saved value is never
  // drawn again, so an edit arrives with that box empty - and empty can only mean 'leave it as it is'. A NEW
  // value has nothing to leave, so there the box is required.
  if (!value && settingsState.piiEditFrom === null) {
    piiNote("a value is required", true);
    return null;
  }
  var from = settingsState.piiEditFrom;
  // THE BOX IS EMPTIED WHATEVER THE ANSWER IS: what is typed there is shown again to nobody, and a refusal that
  // left it full would leave it on the screen for the next person who looks at the page.
  provSet("piivalue", "");
  var box = document.getElementById("piiagent");
  var agent = box !== null && box.checked === true;
  var body = from === null
    ? { what: "add", name: name, value: value, agent: agent }
    : { what: "edit", name: from, to: name, value: value, agent: agent };
  return piiWrite(body).then(function (got) {
    // **THE ROW IS THE CONFIRMATION, so a save that worked closes the card it was typed in** (the owner,
    // 2026-11-26, and unchanged by the card): the row appears, or the row changes, in the list behind it. A
    // refusal keeps the card open with the server's own sentence above the fields - the value does not have to be
    // typed again.
    if (got && got.ok) {
      settingsSet({ piiEditFrom: null });
      provSet("piiname", "");
      dialogClose();
    }
    return got;
  });
}
// THE ACTION THAT REVEALS THAT FORM, and it is a toggle rather than an open-only press: a person who changes their
// mind must be able to put it away without leaving the page (a phone has no Escape, which is this page's own rule).
// **THE VALUE FORM'S WAY OUT** (the owner, 2026-11-27): its submit row is cancel / save like every other form's, and
// cancel empties the draft rather than leaving it for the next opening.
// (`#piicancel` went with the sheet too, and the sentence that stood here named `sheetBind` as what bound it.
// Neither exists: the card's cancel is the card's, and `dialogOpen` hands it `piiCancelValue`.)
const piiGo = document.getElementById("piiaddgo");
if (piiGo) {
  piiGo.onclick = function () {
    // **THE ACTION IS A TOGGLE** (the owner, 2026-11-26): the press that opened the card closes it again, because a
    // phone has no Escape and a page must never offer a form with no way out. It only toggles when it would close
    // the ADD form: with `edit` open, the same press means "start a new one" and it opens that.
    if (dialogIs("value") && settingsState.piiEditFrom === null) dialogCancel();
    else piiFormOpen();
  };
}
const piiForm = document.getElementById("piiadd");
if (piiForm) {
  // A PAGE WITH NO SCRIPT GETS NOTHING FROM THIS FORM, and that is on purpose: the list it edits is drawn by the
  // script, so the form is the script's own and a submit is cancelled rather than posted (a post would land on a
  // route that answers JSON).
  // **A SUBMIT IS THE CARD'S PRESS** (2026-11-25): the card's action control is built by `dialogBuild` and calls
  // `dialogPress`, so a submit of this form goes to the same place - the sheet's own `sheetPress` went with the
  // sheet (68fc187) and left this handler calling a function that no longer existed. One way to submit a form, and
  // it is the page's one action.
  piiForm.onsubmit = function (e) {
    if (e && e.preventDefault) e.preventDefault();
    void dialogPress();
    return false;
  };
  // **AND THE KEYBOARD'S ENTER, WHICH NEVER REACHED THAT SUBMIT AT ALL** (measured in Chrome, 2026-11-25, on the
  // served page): the HTML implicit-submission rule says a form with more than one field that blocks implicit
  // submission and no submit button of its own must not be submitted - so an Enter in this two-field form fired NO
  // submit event, and the card went on saying 'save' while nothing happened. (The same key, in a one-field form
  // built beside it, submitted at once: the key was delivered and the rule is the reason.) So the key asks the card
  // for its action here, the way the rename dialog's own field does, and `onsubmit` stays the submit's ONE route.
  // `dialogPress` locks the card for the length of the press, so a browser that does submit implicitly as well
  // cannot send the same press twice.
  piiForm.onkeydown = function (e) {
    if (!e) return;
    // An IME's own Enter is not a save: the 229 guard both composers and the rename field carry.
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key !== "Enter") return;
    if (e.preventDefault) e.preventDefault();
    void dialogPress();
  };
}
// **NOTHING IS READ AT LOAD** (2026-11-24): the list is this machine's and the block is one press away, so the read
// belongs to the press - `settingsShow` asks on every open, which is also what makes a value added from the terminal a
// moment ago show up. A read here would be a request on every session page for a list nobody has looked at.

// THE DEVICE LIST'S THREE NAMES, DECLARED OUT HERE AND ASSIGNED INSIDE THE BRANCH BELOW.
//
// They are the page's INTERFACE to this section, and the interface was not guessed: the fake-DOM rig that
// drives this page (`tests/loombot_devices_panel_test.ts`) reaches for exactly these three
// (`return { drawDevices, devRevoke, devRevokeAll }`), so a name that moves without them moves out of the
// page's contract. Everything else in the section is internal and captured by closure.
//
// WHY NOT `function` DECLARATIONS INSIDE THE BRANCH: a block's function declarations are scoped to the
// block, so the rig would see `drawDevices is not defined` and the design's pruning would break the page.
// WHY NOT `export function`: a page's script is a flat module with no export statement left after the build
// (`tools/page_build.ts` stops on one), and the rig reads these names off a function body.
var drawDevices = null;
var devRevoke = null;
var devRevokeAll = null;
// AND THE SHEET'S OWN DOOR TO THE LIST: null on the relay build, where the whole section is folded out, and
// `devRefresh` on the machine. `settingsOpenNow` calls it on every open, which is the only thing that ever
// asks for the devices - the list is in this document now, so its PRESENCE no longer says "you are on the
// settings page" and a fetch at load would be a read nobody asked for on every session page.
if (LOOM_CAPS_DEVICES) {
  // THE DEVICE LIST AND TAKING ONE BACK ARE THE LOCAL BUILD'S, AND THIS IS HOW THEY ARE ABSENT FROM THE
  // OTHER ONE: a BUILD-TIME constant, so the bundler DELETES the branch and these lines are not in the
  // edge's bytes at all - not merely undrawn. `docs/client-split.md` §13-14 asks for 更小更快, and bytes
  // are the point; §14 states the split: 本地那份裁掉账户 UI，本地面板只管本机. A client at loombot.ai is
  // not this machine, so it has no device list to manage and nothing to revoke.
  //
  // WHY A BLOCK AND NOT A RUNTIME FLAG: an `export const capabilities = {...}` would only stop the list
  // being DRAWN while all of it still shipped. The names these functions use are declared in here
  // (measured: devLoad, devPost, devRevoke, devRevokeAll appear nowhere else in this file) and there is no
  // `export` between here and `devLoad();`, which is what makes a block safe; `keepFocus` and `authedFetch`
  // are declared outside and used all over the page, so they stay outside.
  /* ==================================================================================================
   * THE DEVICES, AND TAKING ONE BACK (loom-hq/docs/remote-access.md 7.6; built 2026-10-06).
   *
   * ONE PLACE, AND IT IS A PLACE: /settings/devices is the same document as /settings - a third address,
   * exactly the way /settings/models is the model section's - so the list can be linked to, reloaded and
   * reached by Back. THE PAGE'S OWN TWO PARAGRAPHS ARE IN THE SERVED BYTES rather than written here
   * (settings_page.ts), which is the point of them: a person whose script never runs still reads what revoking
   * does and does not do, and this script only ever adds the list and the buttons.
   *
   * THE THREE ROUTES IT TALKS TO are page-agnostic (loombot/devices_api.ts): GET /apis/devices once at load, and the
   * two writes. EVERY ANSWER TO A WRITE CARRIES THE NEW LIST, so nothing here guesses what is left - it draws
   * the state the server has just built, and that is the same projection the load gets.
   *
   * NOT ON A CLOCK, and not embedded either. The list changes when somebody acts ON THIS PAGE, and every act
   * redraws from its own answer; a phone pairing in another tab is a reason to reload, not a reason to ask
   * loombot for the same table forty times a minute. (The model's state IS embedded because a machine with
   * nothing configured has to open a form on first paint without waiting; an empty device list is a sentence,
   * so there is no such state to win here.)
   *
   * IT NEVER DECIDES WHETHER A DEVICE IS STILL ACCEPTED. Every row carries 'live', answered by the same
   * function the GUARD answers with (devices.ts isLive), and the button is drawn from that - a page that
   * re-derived it from a timestamp would be a second answer to the one question this section exists to settle.
   *
   * NOTHING HERE SETS data-focus, and the reason is the panel's own focus trick failing rather than being
   * skipped: the control a keyboard user just pressed is the one a revoke REMOVES, so there is nothing to hand
   * focus back to, and the only other redraw happens at load with nothing focused.
   * ==================================================================================================
   */
  // THE LAST ANSWER, so anything that has to redraw has one to draw from.
  // **AND IT IS READ NOW** (2026-11-27): the last devices answer, kept so a redraw has one to draw from - and
  // 'revoke all' reads its live count, because the card's sentence says HOW MANY.
  var devState = null;
  /** THE ROW'S OWN SENTENCE: when it was paired, and when it was last heard from - or when it was taken away.
   *  ABSOLUTE for the two moments that identify a device (began's own reason: a relative phrase reads as
   *  recency, so two devices would look equally new) and RELATIVE for 'last used', which is a recency question.
   *
   *  **AND IT DOES NOT SAY WHERE THE REQUEST CAME FROM** (2026-11-06, card t20261106-151811-c2ab). This line
   *  carried a fourth part: 'seen from', and the peer's address. An address on a customer's own settings page
   *  answers a question nobody asked, and behind a tunnel it is the tunnel's address rather than the device's -
   *  so it was not even the fact it looked like. The field is still recorded (devices.ts lastIp, evidence for a
   *  reader of the FILE) and this page draws it nowhere: when two rows have to be told apart, the fact that does
   *  it is when each was paired, two words earlier. */
  function devWords(d) {
    var parts = ["paired " + began(d.createdAt)];
    parts.push(
      d.live
        ? (d.lastSeenAt ? "last used " + since(d.lastSeenAt) : "never used yet")
        : "revoked " + began(d.revokedAt) + " - no longer accepted",
    );
    return parts.join(" · ");
  }
  /** WHAT A DEVICE IS CALLED, in its own row and in every sentence that names it - the confirmation, the two
   *  notices. ONE PLACE, because one row was saying two names: the list said 'this browser' and the
   *  confirmation about the same row said 'Revoke Mac - Chrome?', which is the class of defect this card is
   *  about. THE RULE: the device asking is `this browser` (a fact), and any other is the name it paired with (a
   *  label somebody read off a browser once, which this page repeats rather than improves on).
   */
  function devName(d) {
    return d.current ? "this browser" : (d.label || "a browser");
  }
  /**
   * ONE ROW: the name, the sentence under it, and - ONLY while this machine still accepts the device - the one
   * verb that changes it.
   *
   * THE ROW THAT IS ASKING IS MARKED BY ITS NAME AND BY A BRIGHTER BORDER: 'which one is making this request' is
   * 7.6's own question, and it is also the row whose revocation is a LOGOUT, which a person has to be able to
   * see before pressing. It used to be marked by a second word ('this device') beside a guessed name, which said
   * the same thing twice and said the wrong thing first; the name IS the mark now, and the border is the same
   * fact for somebody reading down the list.
   */
  function devRow(d) {
    // **A DEVICE IS A ROW LIKE EVERY OTHER ONE** (owner, 2026-12-02: 这一页的device列表没有复用row对吗？请都改好). It used to be
    // its own component - `.devrow`, a `.devrowmain`, a `.devrowhead`, a `.devrowmeta` and a `.rowcontent` - and it is
    // the same four slots every other row has: the state cell is nothing (a device has no dot), the title is the name,
    // the content line is what the device is and when it was last seen, and the action line is the one verb that
    // changes it. The row that is asking is `here`, which is the row's own mark for "this is the one you are on".
    var acts = null;
    // A REVOKED ROW CARRIES NO BUTTON, and that is not a disabled control being hidden - there is nothing left to
    // revoke, and the row says 'no longer accepted' in words. A disabled button here would be a control whose only
    // story is that it used to do something.
    if (d.live) {
      // **THE PRESS IS THE ROW SLOT, NOT A STRIP INSIDE A STRIP** (owner, 2026-12-03): this built a
      // blockacts div and handed it to Row, which wrapped it in a blockacts of its own. A fragment children
      // become the strip children, so the row own rule draws this press.
      acts = document.createDocumentFragment();
      // **PLAIN TEXT, LIKE EVERY OTHER ROW'S VERB ON THIS PAGE** (the owner, 2026-11-26): it was a hollow box, which
      // made a device row's one control a different drawing from a model row's `edit` / `delete`. The word says what it
      // takes away - a trash icon would say "destroy" to this press, to `delete a model` and to `delete a value`, which
      // have three different consequences - and the danger ink is the only other mark it needs.
      var b = Button({ kind: "danger", children: "revoke" });
      // **NO TOOLTIP, AND THAT IS THE CHANGE** (2026-11-06, card t20261106-151811-c2ab). The hover said 'Revoke
      // this device' - a second name for a row renamed since - and then explained the press it belongs to, which is a
      // label with a gloss under it. What a person must not get wrong is said at the press instead: devWarningOne
      // below asks first, names the row the same way the row names itself, and carries both consequences.
      b.onmousedown = function (e) {
        // THE CARET STAYS WHERE IT WAS, as every control in this file does (keepFocus).
        e.preventDefault();
      };
      b.onclick = function () {
        devAskRevoke(d);
      };
      acts.appendChild(b);
    }
    // THE DEVICE ROW IS A BLOCK: its body is the facts line, its action line is the presses.
    var drawn = Block({
      title: Title({ size: "row", children: devName(d) }),
      titleL: null,
      right: null,
      body: devWords(d),
      acts: acts,
      href: "",
      current: d.current === true,
      className: "devrow" + (d.live ? "" : " gone"),
    });
    // A REVOKED ROW IS MARKED BY ITS OWN CLASS, which is what makes it look like the record it is - a muted name and a
    // dashed border (.devrow.gone, PANEL_CSS) - rather than like a live row that happens to be missing a button.
    // THE KIND IS THE BLOCK CLASS (2026-12-04): passed as className, not concatenated onto what the
    // component decided.
    return drawn;
  }
  /**
   * ONE DRAW, from the load's answer or from any write's own new state - the whole list, rebuilt, exactly as
   * the panel's session list is: the answer IS the list, so a redraw that reused old rows would be a second
   * account of what the server said.
   */
  drawDevices = function (state) {
    if (!state) return;
    devState = state;
    var list = document.getElementById("devlist");
    if (!list) return;
    list.textContent = "";
    var rows = state.devices || [];
    // **THE LIST IS A LIST** (2026-12-02): the container ships as a <ul class="blocklist"> and every row is an <li>,
    // so a screen reader says how many devices there are. `blocklist` owns the bullets, the indent and the hairline.
    fillRowlist(
      list,
      rows.map(function (d) {
        return devRow(d);
      }),
    );
    // THE EMPTY STATE SAYS WHERE THE FIRST DEVICE COMES FROM rather than only that there are none: this page
    // is where somebody lands to find out how pairing works, and the code is printed by loombot's own terminal
    // (there is no route that shows one - pair_code.ts).
    provNote(
      "devempty",
      rows.length
        ? ""
        : "No device has ever paired with this machine. The first one pairs with the six-digit code loom prints in the terminal it is running in.",
      false,
    );
    // AND 'revoke all' IS A CONTROL FOR A NUMBER: with nothing live to take back it is disabled rather than
    // absent, because its absence would be a different claim (that this machine has no such verb).
    var all = document.getElementById("devrevokeall");
    if (all) all.disabled = !state.live;
  };
  /** A refusal, in this section's own line: the server's reason, or the status. */
  function devFailed(got, what) {
    provNote(
      "devmsg",
      what + " did not work: " + (got && got.reason ? got.reason : "the server refused it"),
      true,
    );
  }
  /**
   * **THE CONFIRMATION FOR ONE DEVICE**, and it carries both halves of the truth on purpose.
   *
   * A person who revokes a browser they have lost has to know three things before the press: that it is
   * immediate, that anything that browser is holding ends with it, and - if it is the one in their hand - that
   * THIS page is about to be logged out. And then the half that matters afterwards: what a revocation does and
   * does not take away. It signs that browser out and it does not switch a machine off, and the way back is a
   * new code from the terminal - the sheet's own sentence (`shared/settings_view.ts`, `#devwhat`), said again
   * at the press. IT USED TO SAY THE OPPOSITE: that the relay half of remote access "is not built yet", which
   * was false while the relay was deployed and sold (2026-11-06, card t20261106-071225-ebf0).
   */
  function devLossOne(d) {
    // **ONE SENTENCE, AND IT IS WHAT THE PRESS TAKES AWAY** (the owner, 2026-11-27): a device can no longer open
    // this machine - and if it is the one asking, the one it is being read on, that is a logout right now. What
    // the old `confirm()` message also carried (no restart, sessions ending, a fresh code from the terminal) is
    // the list's own row and the block's own sentence, and a dialog that repeats three of them is the paragraph
    // this page has struck out four times.
    return d.current
      ? "this browser can no longer open this machine, and it is the one you are reading this on - so this page " +
        "is logged out until it pairs again."
      : devName(d) + " can no longer open this machine until it pairs again.";
  }
  function devLossAll(n) {
    // AND THE WHOLE-LIST VERB SAYS THE NUMBER, because "every device" is a count nobody can check against the list
    // in front of them once the card covers it.
    var many = n === 1 ? "1 device can no longer open" : n + " devices can no longer open";
    return many +
      " this machine until they pair again - including the one you are reading this on.";
  }
  /**
   * POST, read as JSON, and never a credential in a URL: the same shape as the model section's provPost, and
   * SEPARATE FROM IT for exactly one reason - WHERE A REFUSAL IS SHOWN. That helper writes into the MODEL's
   * two lines (#provmsg by the list, #provcheck in the form), and a revocation reported under the model's
   * rows is a message on the wrong half of the page. Everything else about the two is identical on purpose:
   * authedFetch first (a 401 IS a lost session, and it is answered by renewing the session and repeating the
   * request -- reading that body as JSON would turn 'log in again' into 'the server refused'), then the
   * parsed object or null, and null when the page is already on its way to the door.
   */
  async function devPost(path, body) {
    var res;
    try {
      res = await authedFetch(
        path,
        body === null ? { method: "POST" } : {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        },
      );
    } catch {
      provNote("devmsg", "loombot did not answer", true);
      return null;
    }
    // THE PAGE IS LEAVING FOR THE DOOR: authedFetch answered null, so there is nothing to read and
    // nothing to draw -- the navigation it started replaces this page in a moment.
    if (res === null) return null;
    var got = {};
    try {
      got = await res.json();
    } catch {
      got = {};
    }
    return got;
  }
  /** ONE ROW'S REVOKE: asked, sent, and the answer draws the list that is left. */
  /**
   * ONE ROW'S REVOKE, ASKED IN THE CARD AND THEN SENT (the owner, 2026-11-27): `devAskRevoke` holds the question,
   * this is the write - one press, one request, and the answer draws the list that is left.
   */
  devRevoke = async function (d) {
    // THE CARD HAS ALREADY ASKED, so it comes down first: the row it is about is behind it, and what a person
    // wants to see next is the row saying 'revoked'.
    dialogClose();
    provNote("devmsg", "revoking " + devName(d) + "…", false);
    var got = await devPost("/apis/devices/revoke", { id: d.id });
    if (!got) return;
    if (!got.ok) {
      if (got.state) drawDevices(got.state);
      devFailed(got, "the revoke");
      return;
    }
    if (got.state) drawDevices(got.state);
    // WHAT IS LEFT TO SAY ONCE THE ROW HAS SAID IT: the row now reads 'revoked <when> - no longer accepted', and
    // the ONE fact it cannot carry is that this session was the device's own - which the row already marks by
    // saying 'this browser'. So the line says the half a person acts on: how they get back in.
    provNote(
      "devmsg",
      got.you
        ? "Revoked " + devName(d) +
          " — this page is logged out. loom prints a fresh code in the terminal it runs in."
        : "Revoked " + devName(d) + ".",
      false,
    );
  };
  /** THE ROW'S OWN QUALM, IN THE CARD: what the device is called, and the one thing the press takes away. */
  function devAskRevoke(d) {
    dialogConfirm({
      title: "revoke " + devName(d),
      loss: devLossOne(d),
      label: "revoke",
      act: function () {
        return devRevoke(d);
      },
    });
  }
  /**
   * THE WHOLE LIST, IN ONE PRESS, INCLUDING THE DEVICE PRESSING IT. Its confirmation says HOW MANY (the card
   * covers the list, so "every device" is a number nobody can check while the question is on the screen).
   */
  devRevokeAll = async function () {
    dialogClose();
    provNote("devmsg", "revoking every device…", false);
    var got = await devPost("/apis/devices/revoke-all", null);
    if (!got) return;
    if (!got.ok) {
      devFailed(got, "revoking every device");
      return;
    }
    if (got.state) drawDevices(got.state);
    var n = got.revoked || 0;
    provNote(
      "devmsg",
      n
        ? "Revoked every device (" + n +
          "). This session is over — pair again with a fresh code from the terminal."
        : "Nothing was live to revoke.",
      false,
    );
  };
  /** AND ITS OWN CARD, with the count in the sentence. */
  function devAskRevokeAll() {
    var n = devState && typeof devState.live === "number" ? devState.live : 0;
    dialogConfirm({
      title: "revoke every device",
      loss: devLossAll(n),
      label: "revoke",
      act: function () {
        return devRevokeAll();
      },
    });
  }

  /**
   * **AT LOAD, AND ONLY WHILE THE SHEET IS SHOWING** - which is what keeps PANEL_JS loadable, fetch-free, on
   * every conversation page and on the picker (a contract two tests hold it to). THE GUARD USED TO BE THE
   * ELEMENT'S PRESENCE: #devlist existed on one page, so "is there something to fill" and "are we on the
   * settings page" were the same question. Since 2026-10-23 the sheet is in the ONE document, so the element
   * is always there and the question is the sheet's own state: a settings ADDRESS opens it before this runs
   * (`settingsFromAddress`, above), and a press opens it through `settingsOpenNow`, which asks itself.
   */
  function devLoad() {
    var view = document.getElementById("settingsview");
    if (!view || view.className.split(" ").indexOf("shut") >= 0) return;
    devRefresh();
  }
  settingsSet({ devWhenOpen: devRefresh });
  /**
   * ASK ONCE, and say so when the ask fails. A failure is NOT drawn as an empty list: 'this machine has never
   * paired with anything' and 'loombot did not answer' are different facts, and the first one is the version a
   * person would act on.
   */
  function devRefresh() {
    authedFetch("/apis/devices").then(function (res) {
      // null means the page is on its way to the door, or a renewal it could not complete -- in both cases
      // there is nothing left to read and the navigation replaces this page in a moment.
      if (res === null) return null;
      return res.json();
    }).then(function (state) {
      if (state) drawDevices(state);
    }).catch(function () {
      provNote("devmsg", "loombot did not answer - reload the page to ask again", true);
    });
  }
  var devRevokeAllButton = document.getElementById("devrevokeall");
  keepFocus(devRevokeAllButton);
  if (devRevokeAllButton) {
    devRevokeAllButton.onclick = function () {
      devAskRevokeAll();
    };
  }
  // AND THE LIST IS READ WHEN THE PAGE OPENS, not at load: the block is one press away.
  devLoad();
}

/* ==================================================================================================
 * THE TRACES CONSENT: ONE SWITCH, AND THE DOOR THAT DID NOT EXIST (card t20261022-t20261023-042640-be0c).
 *
 * THE MARKUP AND EVERY SENTENCE OF THE FIRST PICTURE ARE IN THE SERVED BYTES (`shared/settings_view.ts`
 * `consentState`): whether uploading is on, since when, the workdir it is about, what turning it off does
 * NOT do, and the link to the other half of the decision. This block adds the two things markup cannot: the
 * press, and the machine's answer when a tab has been open across a change made in another one.
 *
 * THE SENTENCES ARE DUPLICATED HERE ON PURPOSE, and the twin is named rather than left to be discovered:
 * `consentPaint` below writes what `consentState` writes, because a page that says one thing before the
 * press and another thing after it is two answers to one question. An edit to one is an edit to both.
 *
 * **AND THE TWIN IS NOW WATCHED** (2026-11-28): the per-role gate reads the RENDERED page, so the first run
 * after the state lines became prose found this half still saying "uploading is OFF ..." - lower case, in the
 * sentence the SCRIPT writes - while the served markup said "Uploading". The one-letter drift this comment has
 * always warned about is now a red claim ("prose: every note starts with a CAPITAL") rather than a thing
 * nobody would notice until they compared two screenshots.
 *
 * IT ASKS WHEN THE SHEET OPENS, not at load - the device list's rule, and the reason this panel stays
 * fetch-free on a conversation page. On the machine the truth is already in the bytes, so the read is the
 * confirmation a second tab owes the first; on the edge it is the ONLY way the section ever learns anything,
 * because that document is built once and served to every phone.
 *
 * THE BOX IS DISABLED IN THE SERVED BYTES AND ENABLED HERE, for the devices' reason: a control nothing is
 * listening to must not look pressable. On the edge it stays disabled until an answer arrives, because until
 * then the page does not know what it would be changing (`data-consent` says which of those it is).
 */
var consentBox = document.getElementById("consentbox");
var consentStateEl = document.getElementById("consentstate");
var consentDir = document.getElementById("consentdir");
var consentSay = document.getElementById("consentsay");
var consentAt = document.getElementById("consentat");
var consentWarn = document.getElementById("consentwarn");
/** THE RECORD AS AN ANSWER STATES IT, written the way the server wrote it (`consentState`). */
function consentPaint(v) {
  if (!v || typeof v !== "object") return;
  var state = typeof v.state === "string" ? v.state : "off";
  var at = typeof v.at === "string" ? v.at : "";
  var on = state === "on";
  if (consentStateEl) consentStateEl.setAttribute("data-consent", state);
  if (consentBox) {
    consentBox.checked = on;
    consentBox.disabled = state === "unread";
  }
  if (consentDir) {
    var dir = typeof v.workdir === "string" ? v.workdir : "";
    consentDir.hidden = !dir;
    consentDir.textContent = dir ? "This workdir: " + dir : "";
  }
  if (consentSay) {
    consentSay.textContent = on
      ? "Uploading is ON for this workdir: each compacted segment is carried to your account."
      : state === "unreadable"
      ? "Uploading is OFF for this workdir, because the record that would say otherwise cannot be read - " +
        "and a record this file cannot read exactly sends nothing."
      : state === "unread"
      ? "Whether uploading is on is a fact about the machine, not about this page: the sheet reads it " +
        "over the link when it opens."
      : at
      ? "Uploading is OFF for this workdir."
      : "Uploading is OFF for this workdir, and it has never been on - there is no consent record here, " +
        "and a workdir with no record sends nothing.";
  }
  if (consentAt) {
    consentAt.hidden = !at;
    consentAt.textContent = !at
      ? ""
      : on
      ? "Turned on at " + at + " - the time the consent was given."
      : "Turned on at " + at +
        ' - kept after a revoke on purpose: the record answers "was this ever ' +
        'on, and since when", which deleting it would destroy.';
  }
  if (consentWarn) {
    var why = state === "unreadable" && typeof v.error === "string" ? v.error : "";
    consentWarn.hidden = !why;
    consentWarn.textContent = why;
  }
}
/**
 * THE MACHINE'S WORD ON THIS WORKDIR. A failure says nothing: the value on screen came from the server and
 * is still the best answer available, so emptying it would say less rather than more.
 */
function consentRefresh() {
  authedFetch("/apis/consent").then(function (res) {
    // null means the page is on its way to the door: there is nothing left to read.
    if (res === null) return null;
    return res.json();
  }).then(function (v) {
    if (v) consentPaint(v);
  }).catch(function () {
    /* the served state stands */
  });
}
settingsSet({ consentWhenOpen: consentRefresh });
/**
 * THE PRESS, AND THE ANSWER IS THE RECORD AS IT NOW STANDS - a revoke keeps the time uploads were turned on,
 * so the page redraws from what the machine says rather than from what was pressed. Nothing here guesses
 * what the file now holds.
 */
function consentSet(on) {
  if (consentBox) consentBox.disabled = true;
  authedFetch("/apis/consent", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ upload: on }),
  }).then(function (res) {
    if (res === null) return null;
    return res.json();
  }).then(function (got) {
    if (!got) return;
    // THE REFUSAL IS PAINTED FIRST AND ITS SENTENCE AFTER: a 409 carries the state as well (a record this
    // machine cannot read), so the state is drawn from the answer and the reason is the last word on screen.
    consentPaint(got);
    if (got.ok !== true && consentWarn) {
      consentWarn.hidden = false;
      consentWarn.textContent = typeof got.reason === "string"
        ? got.reason
        : "loombot refused that";
    }
  }).catch(function () {
    if (consentWarn) {
      consentWarn.hidden = false;
      consentWarn.textContent = "loombot did not answer - the switch is as it was";
    }
    if (consentBox) {
      consentBox.checked = on !== true;
      consentBox.disabled = false;
    }
  });
}
if (consentBox) {
  consentBox.onchange = function () {
    consentSet(consentBox.checked === true);
  };
}
// THE SCRIPT IS HERE, SO THE SWITCH MAY BE PRESSED - except on the edge's built document, where nothing has
// said yet what the switch is about (`data-consent` is "unread" until the first answer).
if (consentBox && consentStateEl && consentStateEl.getAttribute("data-consent") !== "unread") {
  consentBox.disabled = false;
}
/** THE FIRST READ, ON THE DEVICE LIST'S RULE: only while the sheet is showing. */
function consentLoad() {
  var view = document.getElementById("settingsview");
  if (!view || view.className.split(" ").indexOf("shut") >= 0) return;
  consentRefresh();
}
consentLoad();

/**
 * THE CHROME EVERY PAGE NEEDS -- and this is what makes PANEL_JS a whole LIST rather than half of one. The
 * home page loads THIS string plus its own picker script, no PAGE_JS, and gets a working list: the control,
 * the drawer, the scrim, Esc, and the one layout rule the CSS is already in.
 *
 * Everything below moved here FROM client/conversation.js (2026-09-30, unified panels), CUT and not copied, comments
 * and all: the conversation page's script was carrying the list's behaviour, which is how / came to have a
 * banner and /session/<id> a drawer for the same list.
 *
 * IT RUNS AT LOAD, at the end of this string, so on the conversation page it has already run by the time
 * PAGE_JS's own code follows it in the same module script, web.ts inlines both into one block. (The
 * tag itself is NOT spelled out here: this comment is INSIDE that script, where the text would read as a
 * second one to a parser and to web_test.ts, which counts them.)
 */
/**
 * THE CHROME EVERY PAGE NEEDS -- and this is what makes PANEL_JS a whole LIST rather than half of one. The
 * home page loads THIS string plus its own picker script, no PAGE_JS, and gets a working list: the control,
 * the drawer, the scrim, Esc, and the one layout rule the CSS is already in.
 *
 * Everything below moved here FROM client/conversation.js (2026-09-30, unified panels), CUT and not copied, comments
 * and all: the conversation page's script was carrying the list's behaviour, which is how / came to have a
 * banner and /session/(id) a drawer for the same list.
 *
 * IT RUNS AT LOAD, at the end of this string, so on the conversation page it has already run by the time
 * PAGE_JS's own code follows it in the same module script.
 */
// THE TOP ROW'S CONTROLS (unified-panels). Every one of them cancels MOUSEDOWN, which is what keeps the caret
// -- and so the draft -- in the composer: focus moves on mousedown, while a click, a link's navigation and a
// keyboard press (Tab to it, Enter) all still happen. Nothing here calls focus().
//
// **A CONTROL YOU PRESS, NEVER A CONTAINER SOMETHING CAN BE TYPED INTO** (measured 2026-10-23, and the bug
// it caused ran for thirteen days). This cancels mousedown for EVERY press inside el, and cancelling
// mousedown is what places a caret and what begins a selection drag -- so handing it an element that HOLDS
// a field makes that field dead to the mouse while it still takes keystrokes, which reads as 'the dialog
// works but I cannot click or select text in it'. The rename dialog's scrim was handed to it once and that
// is exactly what happened; `renameScrimMousedown` is what that call site is now. Every caller left in this
// tree is a button, or the drawer's #scrim, which is an empty div.
// THE SESSION LIST (#menu). One control, two layouts, and the layout is the one the CSS is in: the same
// 720px line as its media queries, read at the moment of the click.
//
// DESKTOP: shown or hidden, body data-side, remembered per browser as loom.side, beside loom.appw. Only the
// hidden state is stored, so a cleared or broken storage is the default, shown. "rail" is what the store
// held when a collapsed list was a 28px rail, and it still means hidden.
//
// PHONE: a drawer, body data-drawer, and NOTHING remembers it -- a phone starts closed. The scrim, choosing
// a row, #menu again and Esc all close it.
var SIDE = "loom.side";
var menuBtn = document.getElementById("menu");
export function onPhone() {
  return innerWidth <= 720;
}
function listShown() {
  return onPhone()
    ? document.body.dataset.drawer === "open"
    : document.body.dataset.side !== "hidden";
}
// The label says what a press will DO, and the badge's tooltip rides on it, so the sessions needing you
// are named on the control itself (the badge is 8px; see drawPanelMark).
function drawMenu() {
  if (!menuBtn) return;
  var shown = listShown();
  var badge = document.getElementById("menubadge");
  var need = badge && !badge.hidden ? badge.title : "";
  var says = (shown ? "Hide" : "Show") + " the session list" + (need ? " — " + need : "");
  menuBtn.setAttribute("aria-expanded", shown ? "true" : "false");
  menuBtn.setAttribute("aria-label", says);
  menuBtn.title = says;
}
export function setDrawer(open) {
  document.body.dataset.drawer = open ? "open" : "closed";
  drawMenu();
}
function setSide(hidden) {
  document.body.dataset.side = hidden ? "hidden" : "open";
  try {
    if (hidden) localStorage.setItem(SIDE, "hidden");
    else localStorage.removeItem(SIDE);
  } catch { /* no localStorage (private mode, quota, corrupt value): the page works without it */ }
  drawMenu();
}
keepFocus(menuBtn);
if (menuBtn) {
  menuBtn.onclick = function () {
    if (onPhone()) setDrawer(document.body.dataset.drawer !== "open");
    else setSide(document.body.dataset.side !== "hidden");
  };
}
var scrim = document.getElementById("scrim");
keepFocus(scrim);
if (scrim) {
  scrim.onclick = function () {
    setDrawer(false);
  };
}
// CHOOSING SOMETHING closes the drawer: any link in the list (a row, or new session...), and any link in
// the APP MENU. The walk is parentNode, as the panel's own click-away is, and stops at the root it was
// bound to -- so a click that is NOT a link (a row's dots button, the menu's separator, #appclose) leaves
// the drawer exactly where it was.
//
// THE APP MENU IS A ROOT OF ITS OWN, and that is a FIX (2026-10-09). It does not live inside #panel, so
// until this walked it too, a tab clicked there switched the app UNDER a drawer that stayed open -- and the
// scrim (fixed, --bg at 70%, after #app in document order, so it dims the app itself) went on covering the
// app that had just arrived. Xiaohu read that as "the board is grey", and it cleared on a refresh because a
// phone STARTS closed. The scrim, Esc and the list were the other three exits, wired all along.
//
// EVERY ROOT IS LOOKED UP AND GUARDED, and it has to be: this string is loaded alone on the picker, which
// has no app menu (and no app at all), and on /settings. Nothing here reaches for a name only one page has.
function closesDrawer(root) {
  if (!root) return;
  root.onclick = function (e) {
    for (var n = e.target; n && n !== root; n = n.parentNode) {
      if (n.getAttribute && n.getAttribute("href")) {
        // *** A LINK TO THE PAGE YOU ARE ALREADY ON IS NOT A NAVIGATION (Xiaohu, 2026-10-21). *** He pressed
        // 'new session…' in the sidebar WHILE ON the session it opens: the page reloaded, reconnected its
        // socket and rebuilt the transcript, for a page that was already in front of him - the slowest
        // possible way to do nothing. The page marks the current entry itself: `class="… current"` and
        // `aria-disabled="true"` (loombot/home_page.ts), which until now was only a look. It is the fact:
        // pressing the page you are on closes the drawer and sends no request.
        if (n.classList && n.classList.contains("current")) {
          setDrawer(false);
          return;
        }
        // AND THE LINK THE READER JUST PRESSED TURNS GREY AT ONCE. `new session…` is the one control here
        // that LEAVES the page, so it was never disabled: a navigation needs no second press and the page is
        // gone before anything could show. Over the relay that is not true - the navigation takes a second or
        // more - so the only feedback was nothing happening, and it read as a dead button. `.current` is the
        // dim style the sidebar already gives the page you are on (`#panel .open.current`), so the press
        // looks like a press and the page that arrives looks like where you are. Nothing is disabled: a press
        // that does not navigate must still be fixable by pressing again.
        // AND IT IS THE ONLY ENTRY THAT LOOKS CURRENT: the mark is a statement about one page, so adding it
        // here must take it off whatever carried it before. On a plain navigation the new document would do
        // that by arriving; over the relay this panel lives in a frame and a navigation inside it does not
        // replace the sidebar, so a mark that was only ever ADDED stayed on the old entry and the sidebar
        // showed two current pages - the one just pressed and the one whose close had just navigated away.
        // AND THE MARK COMES OFF EVERY OTHER ENTRY, but IT DOES NOT GO ON A LINK THAT ANNOUNCES NOTHING
        // (the owner's console, 2026-11-06). The strip's fill is a duplicate of the row's own link --
        // aria-hidden, no tab stop -- and it was the element the console named, "a.fill current": a node
        // hidden from assistive technology wearing the page's identity. Worse, the early return above reads
        // that class as "this is the page you are on", so the SECOND press on the strip's empty side answered
        // with nothing at all, and a mark left on the row behind it swallowed that row's next press. So the
        // duplicates are cleared like anything else and never marked: a hidden duplicate has no identity to
        // carry. The press still closes the drawer and the link still navigates.
        if (n.classList) {
          for (const other of document.querySelectorAll("#panel .open.current")) {
            if (other !== n) other.classList.remove("current");
          }
          if (n.getAttribute("aria-hidden") !== "true") n.classList.add("current");
        }
        setDrawer(false);
        return;
      }
    }
  };
}
closesDrawer(document.getElementById("panel"));
closesDrawer(document.getElementById("appmenu"));
// ---------------------------------------------------------------------------------------------------
// ONE KEY, ONE LAYER: WHAT ESCAPE CLOSES.
//
// **THIS IS THE ONLY PLACE THAT DECIDES IT.** Until 2026-10-09 there were four listeners and no order: the
// drawer's (here), the provider form's (which stood down by reading body.dataset.drawer), the endpoint
// menu's (on the input, with a stopPropagation), and the app menu's (on the window, in PAGE_JS). ONE press
// could be answered twice, and on a phone - drawer open, the rename dialog open over it - the press closed
// the DRAWER, the thing BEHIND the dialog the person was looking at, and left the dialog over a page with no
// context. Reproduced in Chrome 2026-10-09 at 390x844: one Escape, drawer "closed", dialog still shown.
//
// A LAYER is {name, rank, open, escape}, and the listener takes the OPEN layer with the HIGHEST rank: the top
// of the stack is the only one that hears the key, so NOTHING BELOW IT CLOSES EITHER. A layer that REFUSES
// the key (the rename dialog below) still TAKES the press, because it is the top - refusing is what "the top
// layer wins" means when the top layer has a rule against the key.
//
// RANK IS PAINT ORDER, which on these pages is DOCUMENT ORDER (nothing here carries a z-index - web_test.ts
// counts the zeroes): the rename dialog is appended to <body> last, the app menu sits at the end of the body,
// the drawer and its scrim are fixed over the page, and what the page itself carries is under all of them.
// The ranks have gaps so a layer can be put between two of them without renumbering the others.
// THE TABLE, in one place, top first - and every layer this file owns is in it:
//   100 THE CARD          the ONE dialog (dialogOpen), whatever it is asking: rename, a session's model, a
//                          model or a value, a destructive confirm. Escape is ITS cancel -- the same act as
//                          the cancel control, in every mode -- so the drawer under it never closes by a key
//                          the person pressed at a card. It is the last child of <body>, and only one card is
//                          ever up: opening it shuts the row menu (runPanelVerb). Escape is the card's ONLY
//                          key-way out: a press on its backdrop does nothing (dialogBuild), so the two are not
//                          two answers to the same accident.
//    70 THE ROW MENU        the agent menu on a workspace row (#wslist, panelSheet). UNDER the app menu and
//                          OVER the drawer, because on a phone it hangs from a row INSIDE the drawer: it is
//                          the thing the person opened last, on top of what they were already looking at.
//    60 THE DRAWER          #scrim and #panel, fixed over the page on a phone.
//    40 THE ENDPOINT MENU   the service listbox inside the provider form - a layer of its own because an
//                          Escape that closes the menu must not also close the card the menu is in.
// (80, THE APP MENU, is registered from PAGE_JS with this same function: it exists on one of the two pages
// that inline this script, and PAGE_JS is the file that knows about it. Ranks are global, not per file.)
escLayer("dialog", 100, function () {
  return dlg.shown;
}, dialogCancel);
escLayer("sessionmenu", 70, function () {
  return panelMenuFor !== null;
}, function () {
  panelMenuFor = null;
  drawPanel(panelRowsSeen, panelCurrentSeen);
});
escLayer("drawer", 60, function () {
  return document.body.dataset.drawer === "open";
}, function () {
  setDrawer(false);
});
escLayer("provmenu", 40, provMenuShown, provMenuClose);
// A window resized across the line keeps a label that is true for the layout it is in now.
addEventListener("resize", drawMenu);
var sideSaved = null;
try {
  sideSaved = localStorage.getItem(SIDE);
} catch { /* no localStorage (private mode, quota, corrupt value): the page works without it */ }
document.body.dataset.side = sideSaved === "hidden" || sideSaved === "rail" ? "hidden" : "open";
setDrawer(false);

// ---------------------------------------------------------------------------------------------------
// THE COMPOSER: the box (#in) and the bar (#bar), on every page that has one -- the conversation at
// /session/<id>, and the page with no session yet at /.
//
// **WHY IT IS HERE AND NOT IN client/conversation.js, WHICH IS WHERE IT LIVED UNTIL 2026-10-06.** The conversation
// page inlines PANEL_JS and PAGE_JS; the picker page inlines PANEL_JS and its own short script and no
// PAGE_JS at all. So every behaviour written into PAGE_JS was behaviour the picker page did not have, and
// two of them were reported by Xiaohu: on / the box did not grow when he typed several lines, and what he
// typed there was gone the moment he opened a session. One cause, two symptoms -- the same element, the
// same markup, one difference in which script arrived -- and the fix is the one SHELL_CSS and PANEL_JS
// itself were extracted on: the string BOTH pages inline, rather than a copy inside each page.
//
// NOTHING BELOW MAY READ A NAME THAT PAGE_JS DECLARES. This text runs FIRST (the conversation page is
// parser + panel + page, in that order), so a const down there would be in its dead zone, and a page that
// loads PANEL_JS alone would not have it at all. Every element is looked up here instead, and everything
// the conversation alone needs (the socket, the chips, the renderer, the app panel) stays where it was.

// THE PAGE OWN NAME: /session/<id> is a conversation, and every other path is a page with no conversation on it.
// The picker is "new", which no session id can be -- an id is a run stamp, 20261006T044503 and then -2
// (registry.ts, sessions.ts stamp) -- so a half-written first message has a slot of its own rather than
// landing on some session draft. The page below reads this name too (its panel calls, the app URLs, the
// chips key), where it used to derive the SAME id from the path a second time: one derivation, so the
// draft and the app can never come to disagree about which conversation this is.
// WHERE THIS PAGE IS MOUNTED, and the socket that sits beside it: the page is /session/<id> and its socket
// /session/<id>/ws. Derived from the location rather than templated in, so one PAGE serves every session at any
// mount.
//
// IT LIVES HERE, with HERE below, because two modules need it: the conversation page opens the socket and
// the markdown renderer draws an image's `/shown/` URL, and neither can own the other. The two lines are
// `endsWith`/`slice` rather than a regex because that is what they always were -- the regex this used to
// carry was lost to a template literal's escape processing (a `\b` reached the browser as a backspace and
// the page died with "Unexpected token const" two lines below the real fault).
// READ DEFENSIVELY, exactly as HERE below is, and for the same reason: the chrome alone is driven by tests
// with a fake DOM that has `document` and `innerWidth` and no location at all, and a bare read would stop
// the whole script AT LOAD on the two pages that have no conversation -- where `base` is used by nothing.
// THE LOAD-TIME MOUNT IS GONE (2026-10-18): there is no `base` const any more, because a constant of the
// page's own address is a second answer to a question `location` already answers, and it went stale the
// moment the page could show another session in place. A session switch is a NAVIGATION now, and content
// URLs read the mount when they are built (`contentBase`, below).
const p = (typeof location !== "undefined" && location && location.pathname) || "";

/**
 * THE MOUNT THIS PAGE IS AT **NOW**, for anything that has to name the machine's own path (2026-10-18).
 *
 * THIS REPLACED A LOAD-TIME CONSTANT (`base`), and the fault it removes is worth keeping in view: that
 * constant was a second answer to a question `location` already answers, so it could disagree with the
 * first one - and it did, once the page could switch session without reloading. The symptom was exactly one
 * line: `GET /session/<the session the page LOADED with>/shown/<hash>.png 404` at the relay, because the
 * picture's address named the old session while the edge's prefix mapping used the new one. A switch is a
 * NAVIGATION now (so the two cannot disagree), and this function is what the remaining readers share.
 *
 * SO CONTENT URLS ARE BUILT FROM THIS, NEVER FROM `base`: the picture in the transcript, an upload, an app
 * frame. The page's own API paths (`/apis/...`) are absolute and do not care.
 */
export function contentBase() {
  const now = location.pathname;
  // A PAGE AT "/" IS MOUNTED AT NOTHING, which is why the trailing slash comes off with NO exception:
  // `"/" + "/session/<id>"` is `//session/<id>`, and a browser reads a leading `//` as a HOST -- the picker's own
  // move to the session it just made (`pages/home.js`) would go to `http://session/<id>` instead of to the
  // session, which is not a URL bug a test can notice and a person cannot see.
  //
  // IT IS THE RULE THE LOAD-TIME `base` ALREADY HAD -- `const base = p.endsWith("/") ? p.slice(0, -1) : p`,
  // with `p` = `location.pathname` or "" -- so "/" was "" then and this is a function of the same
  // location now. The `now !== "/"` this was born with (2026-10-18) answered a question nobody asked,
  // and it answered it the other way: it left the root page mounted at "/".
  return now.endsWith("/") ? now.slice(0, -1) : now;
}
/**
 * THE MOUNT A PAGE'S OWN SOCKET HANGS OFF - which is `contentBase()` on every page that IS a conversation,
 * and the PANEL's own mount on a page that is not.
 *
 * WHY IT IS NOT JUST `contentBase()` (2026-11-06, card t20261106-151811-c2ab, the owner's own reading of the
 * local /settings page): the three settings addresses are NOT documents of their own - `loombot/routes.ts`
 * answers `/settings`, `/settings/models` and `/settings/devices` with `page()`, the same bytes `/` gets - so
 * `contentBase()` there is `/settings`, the page asked for `/settings/ws`, and nothing in the server answers
 * that. `loombot/routes.ts` registers `/ws` for the page at `/` and `/session/<id>/ws` for a session, and nothing
 * else; the relay's asset layer answers the same 404. It reached nobody as a 404 though: `conversation.js`
 * reads ONE 404 from its own socket as a deletion, so a machine that had never created a session printed
 * 'this session was deleted - start a new one from the panel' to the person who had just installed it.
 *
 * SO THE ADDRESS OF THE SOCKET IS THE ADDRESS OF THE DOCUMENT, NOT OF THE PATH THAT REACHED IT: on a settings
 * page that is the panel's own home - `/` on this machine, and the device's panel through the relay - which
 * is `appAddress(deviceMount())` with the trailing slash taken off, exactly the mount `contentBase()` answers
 * for the same document reached at `/`.
 */
export function socketBase() {
  var path = (typeof location !== "undefined" && location && location.pathname) || "";
  if (pagePath(path).indexOf(SETTINGS_PATH) !== 0) return contentBase();
  var panel = platform.appAddress(deviceMount());
  return panel.endsWith("/") ? panel.slice(0, -1) : panel;
}
/**
 * THE PAGE'S OWN PATH, with the RELAY CLIENT's device prefix taken off when there is one.
 *
 * THE RELAY CLIENT IS SERVED AT `/server/<id>/...` (`docs/client-split-step2.md`, 2d), so its address
 * carries one more segment pair than the same page does on the machine that holds the data. Every path
 * test in this file is about what the page IS on that machine -- this conversation, the settings page,
 * the picker -- and a test written against `location.pathname` alone answers "not a session page" for
 * for every session the RELAY CLIENT serves. Measured 2026-10-14: `HERE` fell back to "new" and the panel drew the
 * picker over a conversation that was open.
 *
 * `base` IS NOT THIS, and the difference is the point: `base` is what the page ASKS FOR (its socket, its
 * uploads, its images) and those requests keep the prefix -- the edge's worker is what reads the device
 * out of them. This is only what the page IS.
 */
export function pagePath(path) {
  var parts = path.split("/");
  return parts[1] === SEAM.SERVER_SEGMENT && parts[2] ? "/" + parts.slice(3).join("/") : path;
}
/**
 * THE SERVER PREFIX THIS PAGE IS SERVED UNDER: `/server/<id>` under the RELAY CLIENT, and nothing at all on the
 * machine's own origin. `pagePath` takes that segment pair OFF a path; this is the same pair put back in
 * FRONT of one, which is what a move to ANOTHER page of the client needs: `/settings` is at the origin's
 * root on both hosts (`/server/<id>/settings` through the RELAY CLIENT), so a root-absolute move leaves the server
 * behind, and `base` -- the page's own mount, `/session/<id>` -- would ask for a page that does not exist.
 *
 * A FUNCTION AND NOT A CONST, because of WHEN it is read: this module's load-time code (provLoad, above)
 * runs before the declarations at the bottom of the file are assigned, so a const here would be a
 * ReferenceError in a module and a silent `undefined` in the bundle the browser is served.
 */
export function deviceMount() {
  var path = (typeof location !== "undefined" && location && location.pathname) || "";
  var parts = path.split("/");
  return parts[1] === SEAM.SERVER_SEGMENT && parts[2] ? SEAM.SERVER_MOUNT + parts[2] : "";
}
/**
 * **THE ADDRESS A NOTIFICATION OPENS** (card t20261031-213512-50fb): `/server/<id>/?session=<id>`.
 *
 * WHY THE QUERY AND NOT THE SESSION'S OWN ADDRESS. The push is sealed and sent by the ACCOUNT, which knows a
 * device and a session ID and nothing else - it has never seen a path this page invented. So the one spelling
 * the far end can build is the device's own panel address plus the id, and THIS is where that spelling is
 * turned into the session's address: `/server/<id>/session/<id>`, the shape the page opens a session at,
 * with every per-session thing (`HERE`, the socket, the content URLs) keyed off it exactly as if the person
 * had clicked the row.
 *
 * A REDIRECT AND NOT A CONSTANT. `HERE` could be read out of the query directly, and then every content URL
 * built from `contentBase()` - a picture, an upload, an app frame - would carry a mount the page is not
 * actually at. One navigation, to the address the rest of the client already agrees on, costs a page load and
 * buys the absence of a second spelling of "which session is this".
 *
 * THE ID IS CHARSET-CHECKED HERE as well as at the account (`[A-Za-z0-9_-]{1,64}`): a notification that named
 * something else is not an address this page will navigate to, and a stranger's URL in a push must never
 * become one. Everything is guarded - the chrome alone is driven by tests with a fake DOM that has no
 * `location` at all, and this must not be the line that stops those pages loading.
 */
(function adoptSessionQuery() {
  if (typeof location === "undefined" || !location || !location.search) return;
  var id = "";
  try {
    id = new URL(location.href).searchParams.get("session") || "";
  } catch {
    return;
  }
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) return;
  try {
    location.replace(deviceMount() + SESSION_PREFIX + encodeURIComponent(id));
  } catch {
    // A BROWSER THAT REFUSES THE NAVIGATION IS NOT AN ERROR: the page still loads at the device's picker, and
    // the notification's press has already done the only thing it promised - brought the person here.
  }
})();
export var HERE = (function () {
  // TWO SPELLINGS OF A SESSION ADDRESS, AND THE PAGE READS BOTH. `/session/<id>` is the machine's own (it serves
  // the page at the address the data lives at); `/session/<id>` is the RELAY's, one path at two layers - the
  // shape loombot/routes.ts CLIENT_WS already uses for a socket. THE RULE IS NOT `slice(3)` ANY MORE: the two
  // spellings are different lengths now (2026-11-16, the owner's words), so the offset cannot be a reader's to
  // remember - `sessionInPath` (`client/platform.shared.js`) is the one place that knows either one.
  var id = sessionInPath(pagePath(p));
  return id === "" ? "new" : id;
})();
/**
 * THE SESSION THIS PAGE IS SHOWING, AS PAGE STATE RATHER THAN AS A CONSTANT (2026-10-22, card
 * t20261021-041736-11b3).
 *
 * `HERE` IS READ ONCE, AT LOAD, and every per-session thing keyed off it there: the draft slot below, and in
 * `conversation.js` the picture chips, the app strip, the transcript and the current row. That is exactly why
 * the in-place switch of 2026-10-18 (`7675fbe`) was removed the next day (`9aa7960`) -- `HERE` had to become
 * state, and the per-session setup had to become a path that can run twice.
 *
 * THIS IS THE WHOLE OF THE STATE. What moves with it is what was DERIVED from it at load (`DRAFT` here and
 * four names in conversation.js, listed where the switch is); what does not move is the document, the script,
 * the stylesheet, the panel's rows or the link to the relay.
 */
export function setHere(id) {
  HERE = id;
  DRAFT = "loom.draft." + HERE;
}

// THE BOX, THE BAR, AND WHAT THE BAR SITS OVER. The page below uses these same names for its renderer and
// its drop target, so there is ONE handle per element rather than a second account of which is which. What
// the bar covers is the transcript on a conversation and the welcome column on the picker (#log, #home):
// web_shell_css.ts gives both the same 96px of bottom room, and this is the code that keeps that room
// honest as the box grows. The name log is the element under the bar on either page, because every guard
// below reads it and the id is only how THIS page spells the thing the bar sits over.
export var inp = document.getElementById("in");
// AND THE WRAPPER'S ONLY JOB IS THE AUTOFILL SUPPRESSION (shared/web_page_html.ts, second rung, 2026-10-24):
// a form this page never submits, so the submit is refused HERE rather than by an inline handler, which the
// page forbids on principle - an inline on... cannot see a module's functions, and the rule is tested.
const composerform = document.getElementById("composerform");
if (composerform) {
  composerform.addEventListener("submit", function (e) {
    e.preventDefault();
  });
}
export var bar = document.getElementById("bar");
export var log = document.getElementById("log") || document.getElementById("home");
// Whether the reader is at the live edge of the page. Set here rather than on the conversation page
// because the picker box grows into the same room.
export var atBottom = true;
// **THE READER'S PLACE IS READ FROM THE LOG, BECAUSE THE LOG IS WHAT SCROLLS** (card
// t20261028-043441-1e6c). The document cannot scroll at all: the shell is a grid whose middle row is the
// transcript (shared/web_shell_css.ts), and #log is the one scroll container in the page. The four readings
// below are #log's own numbers and nothing else -- scrollTop, clientHeight, scrollHeight, scrollTop again
// -- which is what they always meant, now that the thing they are read from is the thing that moves.
//
// **AND THE WINDOW IS NOT A SECOND POSSIBILITY ANY MORE, WHICH IS WHAT THE SHELL BUYS.** These four used to
// ask WHICH window scrolls: served by loombot the reader scrolled the document, and a relay shell that put
// this page in a frame as tall as its CONTENT made the PARENT the window that scrolled -- nothing inside
// such a frame ever scrolls, its innerHeight is the whole frame rather than the window the reader is
// looking through, and a scrollTo taken inside it moves nobody, so atBottom could never leave its initial
// true and every message took a reader who was up to the live edge. With the transcript scrolling itself,
// both of those shapes answer the same and the same code serves them: #log is inside whatever frame it is
// in, and scrolling it scrolls the transcript wherever the frame stands. The branch went with the reason
// for it -- the frame shell it guarded is retired (`relay/peer/main.ts`, deleted 2026-10-19) -- and the one
// shape that could not survive the deletion, a PARENT that scrolls, is the shape the grid removed.
// MEASURED both ways (test/browser-test/composer_jump_rig.ts): as the document, the page scrolled to
// scrollY 1040 while this log's scrollTop stayed 0 at every step; as a shell, scrollY is 0 and these
// numbers are the transcript's.
function readerY() {
  return log && typeof log.scrollTop === "number" ? log.scrollTop : 0;
}
function readerViewport() {
  return log && typeof log.clientHeight === "number" ? log.clientHeight : 0;
}
export function readerHeight() {
  return log && typeof log.scrollHeight === "number" ? log.scrollHeight : 0;
}
export function readerScrollTo(y) {
  if (!log) return;
  log.scrollTop = y;
  // WHAT THE PAGE ACTUALLY PUT THE READER AT, READ BACK (card t20261104-174810-7101). A browser clamps the
  // write to what there is to scroll, so the number asked for is usually NOT the position the box then holds -
  // and the echo below compares against the box's own.
  wroteY = Math.round(readerY());
}
/**
 * **THE ECHO OF THE PAGE'S OWN WRITE IS NOT THE READER** (card t20261104-174810-7101).
 *
 * A write to scrollTop makes the browser fire a scroll event AT THE RENDERING STEP, and by then the transcript
 * may have changed height under it - a picture drawn in the same pass decodes and adds its bytes. MEASURED in
 * headless Chrome at 390x844 on this page: the page stuck a session's rows to the bottom at scrollTop 2558
 * (scrollHeight 3295), the picture decoded to 3548, and the echo of the page's own write then read
 * "737 + 2558 of 3548" - 253px short of the bottom - about a reader the page had just put at it. Read as the
 * reader, it demoted `atBottom` and the picture's own load found a reader it must not follow, so the session
 * ended 253px above its end. That is the whole of `wroteY`: the position the page itself last put the reader
 * at, cleared by the first reading that is not it. A reader who moved shows a different position; a reader who
 * did not cannot be moved by anything but this code.
 */
var wroteY = null;
// **A SWITCH IS A NEW DOCUMENT, SO THE FIRST STICK-TO-BOTTOM IS NOT CONDITIONAL** (card
// t20261104-174810-7101).
//
// A session switch does not navigate: `switchTo` empties the transcript and draws the arriving session's
// rows in the same box (`client/conversation.js` resetConversation). That makes the arriving transcript a
// NEW DOCUMENT in the sense this file means - there is no reader position in it to preserve, because nobody
// has read it yet - even though the page's own file is the one document it always was (the note below is about
// a document WRITTEN over a live one, `document.open()`, and nothing in the tree does that).
//
// THE TWO THINGS THE MEASUREMENT ASKED FOR, and they are the whole of the rule:
//
//   ① THE ARRIVING DOCUMENT IS AT ITS OWN EDGE, because that is what a document with no reader in it is - the
//     same reason `atBottom` starts true at load. `readerNewDocument` says so, and it also forgets the
//     memories that belong to the box the reader LEFT: the viewport height the last reading was taken at, and
//     the edge the keyboard's resize path trusts. WITHOUT THIS a reader who had scrolled up in the session
//     they were leaving arrived with `atBottom` false, and the rows of the session they arrived at drew
//     without ever being stuck to (measured: the card's first cause).
//   ② THE ARRIVAL'S STICK IS NOT CONDITIONAL, AND IT IS ALSO THE READING THAT SAYS THE READER IS AT THE EDGE
//     (`atBottom` and `edgeSeen` true). The second cause is a scroll event the swap itself causes: emptying
//     the log clamps scrollTop to 0, the browser delivers that event AT THE RENDERING STEP, and it can arrive
//     after the arriving rows have given the box a height - so `readerMoved` reads "2000px above the bottom"
//     about somebody who never moved, and a stick gated on `atBottom` would never run. Measured with the
//     gate removed: the arriving rows land and the reader stays at the top, intermittently, depending on how
//     fast they land. Writing the flags back on the stick is what makes the frames AFTER the swap follow
//     again - without it the arrival is stuck to once and the next frame is not.
//
// `arriving` CLEARS AT THE FIRST STICK TAKEN AT THE ARRIVING CONTENT'S OWN HEIGHT (`readerStick`), not on a
// timer and not on a scroll event: a height is the fact the card asks for. From that moment the ordinary rule
// is back - a reader who scrolls up in THIS session stays put.
export var arriving = false;
/**
 * THE DOCUMENT BECAME A NEW ONE: called from the ONE function that empties the transcript for another session,
 * because that is the moment the page stops showing one session and starts showing another. Nothing else may
 * call it - a second caller here would be a second place that decides when a transcript is new.
 */
export function readerNewDocument() {
  atBottom = true;
  edgeSeen = true;
  lastReadingViewportH = null;
  arriving = true;
}
/**
 * THE ONE STICK-TO-BOTTOM, AND THE ONLY CONDITION ON IT (card t20261104-174810-7101).
 *
 * THREE CALLERS AND ONE QUESTION. The conversation page's render calls it once the arriving rows are in the
 * tree (the moment the new content has a height); a picture in that transcript calls it when its bytes arrive,
 * which is the height a picture adds AFTER the rows were drawn; and nothing else does.
 *
 * THE GATE IS THE RULE: a reader who is up in THIS document stays up (`atBottom` false and `arriving` false,
 * so this returns), and the arriving transcript - which has no reader in it yet - is stuck to the edge however
 * the rows land. NOT WHILE THE ON-SCREEN KEYS ARE UP (card fac6's fifth experiment): the follow stands down
 * with the keyboard, for the reason `syncBarSpace` gives, and `arriving` then stays set so the next draw
 * does it.
 */
export function readerStick() {
  if (keysAreUp()) return;
  if (!arriving && !atBottom) return;
  arriving = false;
  // A STICK TO THE EDGE IS THE PAGE SAYING THE READER IS AT IT, which is the reading `readerMoved` would
  // have taken from the (clamped, brand new) box and could not: this document is at its own end, so the
  // frames that follow are allowed to keep it there.
  atBottom = true;
  edgeSeen = true;
  readerScrollTo(readerHeight());
}
// **NOTHING HAS TO REMEMBER THE READER'S PLACE ACROSS DOCUMENTS, BECAUSE NOTHING MAKES A SECOND ONE**
// (board t20261019-100130-7e52). No code in the tree writes a document over a live one, so a note about
// "replaced under a reader who never left" could only ever answer false, be written on every scroll and be
// read by nothing. What a reader comes back to is decided in ONE place: the first frame's
// `if (atBottom) readerScrollTo(readerHeight())` (client/conversation.js), which is true in a fresh
// document and so lands on the newest message.
//
// A MARK NOTHING SETS IS NOT WORTH READING, and the reverse holds too: if a document is ever written over a
// live one again, the WRITER has to exist first, and a note like this has to come back with it.
// WHERE THE LOG WAS WHEN IT WENT BEHIND THE APP PANEL, taken by openApp (PAGE_JS) BEFORE the panel hides it:
// on a phone body[data-app=on] #log is display:none, and a box that is not rendered has no scroll position
// at all. foldApp is the other end of this.
export var hiddenAtBottom = true;
export var hiddenY = 0;
export function logHideRemember() {
  // ALREADY HIDDEN: atBottom is then a reading of a document with no log in it, and not of the reader.
  if (document.body.dataset.app === "on") return;
  hiddenAtBottom = atBottom;
  // ROUNDED, because it is an offset and not a reading: a number either way, and the callers compare
  // it with > and hand it to scrollTo.
  hiddenY = Math.round(readerY());
}
// THE HEIGHT THE LAST READING WAS TAKEN AT, and nothing else: it lets a reading recognize that the
// window it is measuring is not the one the reader was standing in a moment ago. Null until the first.
var lastReadingViewportH = null;
// **AND THE EDGE MEMORY THE RESIZE PATH TRUSTS.** atBottom above is the live flag and keeps its own
// rule; this one answers the one question a keyboard resize asks -- was the reader at the live edge
// before their window changed size under them -- and only two readings may move it: one that finds
// them at the edge, and one that finds them off it by more than the bar is tall. True to start, for
// the same reason atBottom starts true: a fresh document IS at its own edge.
var edgeSeen = true;
function readerMoved() {
  // **A SCROLL EVENT THAT CANNOT SAY ANYTHING BUT "AT THE BOTTOM" IS NOT THE READER'S.** A document with
  // less to scroll than the window is tall is at its own bottom wherever the reader is standing, so the
  // reading says nothing about them -- and a document the browser has NOT laid out yet reports exactly that:
  // measured in real headless Chrome at 390x844 on this page's bytes, body.scrollHeight 154px in an 844px
  // window, y=0, and #log with no children. Read as the reader, such an event would say "at the bottom" to
  // someone who is up in their history, and the render that follows would take them to the live edge and go
  // on doing it on every frame until they scrolled again. THE RULE IS THE LAYOUT'S: nothing in the document
  // to scroll, nothing in the reading about the reader.
  if (readerViewport() >= readerHeight() - 40) return;
  // AND NEITHER IS THE ECHO OF OUR OWN WRITE (see wroteY): a reading that is exactly where the page last put
  // the reader says nothing about them, whatever the transcript's height has done since.
  if (wroteY !== null && Math.round(readerY()) === wroteY) return;
  // **A READING TAKEN WHILE THE VIEWPORT IS CHANGING HEIGHT IS NOT THE READER'S SCROLL** (iOS's soft
  // keyboard, card t20261024-183405-a7de): opening the keyboard shrinks the viewport the reader stands
  // in, and iOS scrolls the page itself to keep the caret visible, so the scroll events arrive while
  // innerHeight is still moving. Such a reading answers "is the reader at the bottom of a viewport
  // that is going away" -- FALSE for a reader who never moved -- and the demotion it writes turns
  // syncBarSpace's follow off from then on: the document between the last followed edge and the
  // keyboard renders as the gap above the composer, one step at the keyboard, then stable. Refuse it.
  var h = +readerViewport();
  if (lastReadingViewportH !== null && h !== lastReadingViewportH) {
    lastReadingViewportH = h;
    return;
  }
  lastReadingViewportH = h;
  atBottom = readerViewport() + readerY() >= readerHeight() - 40;
  wroteY = null;
  // AND THE SAME READING FEEDS THE EDGE MEMORY, under a rule the keyboard cannot trip: iOS's own
  // caret-keep scroll can leave the reader short of the edge by no more than the focused element's own
  // bar (the caret sits inside it), so a shortfall past the bar is a reader who scrolled, and only
  // that unsets the memory. The bar's height is guarded like every reading of it: a hidden bar
  // measures zero (barHidden), and a fake with no layout has no height at all.
  var shortfall = readerHeight() - (readerY() + readerViewport());
  var barH = bar && typeof bar.offsetHeight === "number" ? bar.offsetHeight : 0;
  if (atBottom) edgeSeen = true;
  else if (shortfall > 40 + barH) edgeSeen = false;
}
// **THE TRANSCRIPT'S EVENTS ARE THE READER'S, BECAUSE THE TRANSCRIPT IS WHAT SCROLLS** (card
// t20261028-043441-1e6c; it was the window's listener, and the parent's in a frame that scrolled). One
// listener, on the one scroll container, wherever this page is served from. A document with no #log --
// /settings, the chrome alone -- listens to nothing, which is right: it has no transcript to follow. The
// DOM fake has no layout and fires no scroll events, so this is inert there and the readings above are
// what its tests call.
if (log && typeof log.addEventListener === "function") log.addEventListener("scroll", readerMoved);
// composed -- it is not the person saying send. Measured in headless Chrome over CDP
// (Input.imeSetComposition, then Enter): the keydown arrives as key "Enter", keyCode 229, isComposing
// true, and the conversation handler SENT the half-composed text to the agent. keyCode 229 is the older
// signal for the same state, checked too: Safari is widely reported to send it with isComposing false (not
// measured here -- only Chrome was). BOTH composer boxes ask this one question, which is the point: the
// rule cannot drift between the page that sends and the page that starts a session.
export function imeEnter(e) {
  return !!(e.isComposing || e.keyCode === 229);
}

// **The log must reserve the bar's ACTUAL height, not a guess.**
//
// It was a fixed 96px of padding-bottom. The textarea grows to 40vh, so once a message ran past two lines the
// bar covered the end of the conversation — and because the padding never changed there was nothing to scroll
// to: the only way to read the covered text was to delete what you had typed. Reported by Xiaohu.
//
// Called from autoGrow, from the status update and on resize, because all three change the bar's height.
// A HIDDEN BAR IS NOT A SHORT BAR, and this one is a bug Xiaohu hit on 2026-10-02: on a phone the app panel
// hides #bar AND #log entirely (the media query in web_shell_css.ts), so offsetHeight reads 0 — and every
// measurement taken while it is open is a measurement of NOTHING. Typing, then an app opening, then tapping
// Hide, came back to a collapsed composer: autoGrow had written a 0px height from a textarea that was not
// rendered, that inline style outlived the panel, and nothing re-ran it until a session switch re-rendered
// the bar. The guard is inert against the DOM fake, which has no layout at all (offsetHeight is undefined
// there), so the fake-driven tests keep exercising the paths below.
function barHidden() {
  return !!bar && bar.offsetHeight === 0;
}
export function syncBarSpace() {
  if (!bar || !log.style || barHidden()) return;
  // THE WALK CORRECTION RUNS FIRST (card t20261025-165753-864d): it may raise the bar onto the
  // keyboard's top edge, and the shell's own row gives up the room for it (setWalk).
  correctWalk();
  // AND THE BOTTOM-FOLLOW STANDS DOWN WHILE THE KEYS ARE UP (2026-10-25, card fac6's fifth experiment, and
  // it is Xiaohu's own observation that made it obvious): the gap appears ONLY when he types at the BOTTOM
  // of the transcript, and is GONE after scrolling up - because scrolled up `atBottom` is false and this
  // line does not run. Scrolling to `scrollHeight` at the moment the keyboard opens sends the document's end
  // to a place iOS then pans past, and the canvas beyond is the gap. With the keys up the composer is
  // already the document's last element and iOS keeps the caret visible by itself: nothing here needs to
  // scroll, so nothing does. The resting height is what tells the keys from a desktop focus - on this iOS
  // innerHeight and visualViewport.height agree with each other, so only a remembered keyboard-down height
  // can tell them apart.
  if (atBottom && !keysAreUp()) {
    readerScrollTo(readerHeight());
  }
}
/**
 * ARE THE ON-SCREEN KEYS UP? THE FOLLOW'S QUESTION, AND NOT THE SEAT'S (see `barSeat`): what this answers
 * decides only whether the page may scroll the transcript to its end, where a wrong answer costs a reader
 * one re-follow and never a stray px. A remembered height, because this iOS reports the SAME innerHeight and
 * visualViewport.height with and without them (measured: 343 == 343 with the keyboard, 713 without) - so the
 * only honest signal is a drop against a height the page recorded while they were down. 100px, because a
 * browser chrome change moves it by tens and a keyboard by hundreds.
 */
var restingHeight = 0;
export function keysAreUp() {
  if (typeof innerHeight === "number" && innerHeight > 0) {
    if (!restingHeight || innerHeight > restingHeight + 100) restingHeight = innerHeight;
    return innerHeight < restingHeight - 100;
  }
  return false;
}
// **THE COMPOSER WALKS DOWN WHILE DELETING LINES -- THE CORRECTION PUTS IT BACK** (card
// t20261025-165753-864d, the fix: Xiaohu's screenshots, rows #27/#153 healthy, #316/#317/#318
// walking). Per delete an input shrinks the document by a line while scrollY and the bar hold; then a
// vv scroll pans the visual viewport UP a line to keep the caret, and the fixed bar -- a child of the
// LAYOUT viewport -- is left a line lower on screen: its vv-relative bottom exceeds vv.height by
// exactly the shortfall, and repeating the delete walks the composer under the keyboard. THE FLUSH
// CONDITION THE ROWS SHOW: dcm == vvt + vvh (679 == 336 + 343); the walk rows are short by a line
// each (679 - 289 - 342 = 48, then 679 - 265 - 342 = 72). THE CORRECTION raises the bar by that
// shortfall -- the bar's margin-bottom, NEVER a page scroll, which would fight the caret-keep -- recomputed
// on every visual-viewport event while the keys are up, because WebKit decides per delete whether to
// pan and nothing here may assume either way. The gate is the shortfall beside the VIEWPORT FACT (`barSeat`
// below): atBottom and edgeSeen both read FALSE on the phone with the keys up (round one), so a flag-gated
// correction never fires there; and a desktop pinch-zoom -- which makes vvt + vvh fall short of dcm the same
// way -- is kept off the bar by the same fact, because a zoom leaves `innerHeight` at the layout viewport's
// height (`barSeat` carries that argument). 8px, because the signal is a 24px line and the vv jitters by
// ones. The transcript's row gives back the raised room with it (setWalk), so the log keeps
// ending where the composer begins. THE PROBE THAT MEASURED THIS IS GONE in the same change: its parameter
// is inert, the bytes carry neither instrument, and the ceiling test carries the story (a62d4f8).
var walkOffset = 0;
export function walkShortfall(dcm, vvt, vvh) {
  return dcm - (vvt + vvh);
}

// **THE BAR'S SEAT IS THE FACT'S, NOT THE FOCUS'S** (Xiaohu, 2026-11-07, the second report on the same
// afternoon: the keys closed, the composer stayed up the screen with the keyboard's height of blank under it,
// and a reload was still the only thing that put it right -- while ROTATING the phone to landscape and back
// FIXED it and SCROLLING THE PAGE did NOT. That pair is the diagnosis, and it is his: a value a LAYOUT PASS
// recomputes is put right by a rotation and by nothing that merely scrolls, and the value left standing is
// `setWalk`'s own px under the bar -- not a scroll offset, and not the shell's height alone).
//
// THE NUMBERS WERE ALL HERE AND THE GATE THAT USED THEM WAS THE WRONG ONE. `setWalk` (above) writes the walk's
// shortfall as `margin-bottom` and clears it to "" when the correction answers NO RAISE, and that answer came
// from `keysAreUp()` -- a REMEMBERED height that only ever GROWS, so any >100px viewport change the page sees
// makes it answer "keys up" until a reload (the library entry `keyboard-close-stale-shell-height` records the
// trap: this phone's toolbar is 144px, past the 100px line). From then on the clear is REFUSED even with the
// keys down and the visual viewport back at the layout viewport -- so in practice `focusout` was the only path
// that ever cleared, and a phone's keyboard can be closed with the BROWSER's OWN HIDE BUTTON while the box still
// holds the caret: no focusout is delivered, and the keyboard's height of margin stands until something forces a
// layout pass. `interactive-widget` being ignored is why the shell's height could not be the answer either: on
// this browser the keyboard resizes the VISUAL viewport, and the layout viewport stays put (measured, round one).
//
// SO THE ZERO DEPENDS ON THE FACT: when the window's viewport has come back up to the LAYOUT viewport's height
// -- nothing is over the bottom edge of the page, so the keys are gone -- the seat is ZERO, whoever closed the
// keyboard and wherever the caret is. It asks no focus question and it consults no remembered height, so no
// earlier reading can poison it.
//
// IT ALSO COVERS THE CASE `keysAreUp()` WAS WRITTEN FOR, with no remembered number: a desktop PINCH-ZOOM makes
// `vvt + vvh` fall short of the layout viewport exactly as a keyboard does, and it moves `innerHeight` NOT at
// all -- so the viewport is still AT the layout viewport and the seat stays zero. A soft keyboard is the only
// thing that shortens the window's own viewport, which is the whole reason this reads `innerHeight`.
//
// 8px, because the vv jitters by ones and the signal is the shortfall that lifts the bar; `barSeat` is a pure
// function of the three numbers the correction already reads, so a test can hold it against the three moments
// a phone is reported in -- keys up, keys closed with the caret still in the box, keys closed after a blur --
// with no phone and no layout at all.
var SEAT_TOLERANCE = 8;
/**
 * HOW MUCH MARGIN UNDER THE COMPOSER: the walk's shortfall while something really is over the page's bottom
 * edge, and ZERO the moment the viewport is back at the layout viewport's height.
 *
 * `short`    `walkShortfall(layoutH, vv.offsetTop, vv.height)`, the px the bar must be lifted by.
 * `layoutH`  `documentElement.clientHeight` -- the layout viewport, which the phone leaves where it is.
 * `viewH`    `innerHeight` -- the window's own viewport, which is what the keyboard shortens.
 *
 * ZERO IS NOT A MEASUREMENT, either way round: a reading of nothing (a hidden bar, a fake with no layout, a
 * window that answers no height at all) raises nothing rather than raising NaN.
 */
export function barSeat(short, layoutH, viewH) {
  if (!(layoutH > 0) || !(viewH > 0)) return 0;
  if (viewH >= layoutH - SEAT_TOLERANCE) return 0;
  return short > SEAT_TOLERANCE ? short : 0;
}
// The raise, written once per change and no more: an unchanged answer writes nothing, which is what
// makes the every-event recompute idempotent rather than cumulative.
function setWalk(raise) {
  if (raise === walkOffset) return;
  walkOffset = raise;
  // **THE SHELL GIVES UP THE ROOM; THE BAR IS NOT LIFTED OUT OF IT** (card t20261028-043441-1e6c). This
  // wrote `bar.style.bottom`, which was the correction while the bar was position:fixed -- a box pinned to
  // the layout viewport could be lifted off its own bottom edge. The bar is the grid's third row now, and a
  // static box has no bottom; a margin under it raises it by the same number, and the transcript's row
  // shrinks by the same, so the visible area of the log ends where the keyboard starts rather than the
  // composer floating over text the reader can no longer reach. The gate, the sign, the 8px threshold and
  // the idempotence are unchanged. THE PHONE IS STILL THE ORACLE for the pan this corrects: the rig cannot
  // reproduce it (a mocked visual viewport changes what the page READS, not where Chrome paints), which is
  // what the shrink rig recorded on 2026-10-25.
  bar.style.marginBottom = raise ? raise + "px" : "";
}
// **THE BAND IS GONE, AND ITS GOING IS THE SHELL'S** (card t20261028-043441-1e6c). writeBand wrote
// `log.style.paddingBottom = bar.offsetHeight + 24 + walkOffset` on every streamed frame, because a FIXED
// composer overlapped the document and the transcript had to reserve the room it took. The composer is a
// row of the shell now: it cannot overlap the transcript, so there is nothing to reserve for, and the log's
// padding is the stylesheet's own rhythm. MEASURED: the reserved room was 114px of blank under the last
// line at every step of a stream; it is the 16px the sheet asks for.
function correctWalk() {
  if (!bar || !bar.style || barHidden()) return;
  var vv = typeof visualViewport !== "undefined" && visualViewport ? visualViewport : null;
  var dcm = document.documentElement;
  var layoutH = dcm ? Number(dcm.clientHeight) : NaN;
  var short = walkShortfall(
    layoutH,
    vv ? Number(vv.offsetTop) : NaN,
    vv ? Number(vv.height) : NaN,
  );
  // THE SEAT IS `barSeat`'s ANSWER AND NOT `keysAreUp`'s (see the note beside it): the remembered height
  // could only ever REFUSE this clear, and a refusal is what the owner's phone showed for a whole afternoon.
  // `Number(innerHeight)` rather than the bare name, because a rig hands the page an object that coerces and
  // a browser hands it a number -- one reading, both homes.
  setWalk(barSeat(short, layoutH, Number(innerHeight)));
}
// AND THE CORRECTION RIDES EVERY VISUAL-VIEWPORT EVENT, registered at load beside the page's own
// listeners: the pan arrives as a vv scroll (and the keyboard itself as a vv resize), and a correction
// that only ran on inputs would be a delete late.
if (
  typeof visualViewport !== "undefined" && visualViewport &&
  typeof visualViewport.addEventListener === "function"
) {
  visualViewport.addEventListener("scroll", function () {
    correctWalk();
  });
  visualViewport.addEventListener("resize", function () {
    correctWalk();
  });
}
// **AND THE ONE EVENT A BROWSER OWES US WHEN THE KEYBOARD GOES AWAY** (Xiaohu, 2026-11-07: the composer
// stayed up the screen after the keys closed and left the keyboard's height of blank under it, and only a
// reload brought it down). Everything above rides `visualViewport`, and a browser may deliver none of it:
// with `interactive-widget` ignored the layout viewport does not change, so not even `resize` on the window
// arrives -- and the raise `setWalk` wrote then stands, as a bar lifted off its own row with nothing under
// it. THE BOX LOSING FOCUS IS THE SIGNAL THAT IS ALWAYS DELIVERED: a soft keyboard cannot go away while the
// element it was opened for still holds the caret. `syncBarSpace` is what puts the composer back -- it
// re-runs the correction from the live viewport and re-follows the end when the keys are down.
if (inp && typeof inp.addEventListener === "function") {
  inp.addEventListener("focusout", function () {
    syncBarSpace();
  });
}
// **A KEYBOARD RESIZE DOES NOT UN-FOLLOW THE BOTTOM** (card t20261024-183405-a7de): the soft keyboard
// shrinks the window the reader stands in -- the keyboard moved their window, not their place -- so a
// reader the page last saw at the live edge is still there, and the resize re-follows them onto the
// document's end, where every later input's syncBarSpace keeps them. What used to switch the follow
// off was the wrong measurement this card names: readerMoved's answer, taken while the viewport was
// the keyboard's rather than the reader's. A reader up in their history (edgeSeen false) is left
// exactly where they are, as before; a bar the app panel is hiding measures zero and gets no follow,
// because the fold owns the reader's place across it (hiddenAtBottom, above).
addEventListener("resize", function () {
  if (!log || !log.style) return;
  var wasAtEdge = edgeSeen;
  syncBarSpace();
  if (!wasAtEdge || barHidden()) return;
  atBottom = true;
  // AND NOT WHILE THE KEYS ARE UP, for the same reason syncBarSpace stands down: this listener fires
  // EXACTLY when the keyboard opens, which is the one moment the follow must not run (card fac6).
  if (!keysAreUp()) readerScrollTo(readerHeight());
});

export function autoGrow() {
  // Guarded because this runs against a DOM fake too, which has no layout: 'scrollHeight' is undefined
  // there and would set a height of "NaNpx". The browser path is unchanged.
  if (!inp || !inp.style || typeof inp.scrollHeight !== "number") return;
  // AND NEVER WHILE THE PANEL HAS THE COMPOSER (barHidden): a textarea that is not rendered reports a
  // scrollHeight of 0, so this used to write "0px" — see the note on barHidden.
  if (barHidden()) return;
  inp.style.height = "auto";
  // THE BOX'S CAP IS THE WINDOW'S, NOT THE TRANSCRIPT'S (card t20261028-043441-1e6c): it is the same 40vh
  // the stylesheet already caps #in at, and the transcript's height is the wrong number to grow against now
  // that the composer's own row is what takes the room from it -- a cap read off the log would shrink as the
  // box grew and the two would chase each other. Before the shell change these were the same number
  // (readerViewport() was innerHeight); the number is unchanged, its source is now named.
  inp.style.height = Math.min(inp.scrollHeight, Math.round(innerHeight * 0.4)) + "px";
  // The bar just changed height, so what the log has to reserve changed with it.
  syncBarSpace();
}

// 'oninput', not addEventListener, because every other handler on this page is assigned the same way
// (onkeydown, onclick, onmessage) — and the DOM fake in tests/fixtures/loombot_page.ts runs this
// script for real, so an API the fake lacks fails the suite rather than the browser.
// THE DRAFT SURVIVES A WORKSPACE SWITCH. Asked for by Xiaohu 2026-09-23: "the input box content of one
// workspace will be gone once I switch to another workspace and back. Please fix this so that my type for
// each workdir is not lost when switch workspace on loombot."
//
// Switching SESSION keeps the box now (2026-10-22, card t20261021-041736-11b3): a switch inside the document
// saves this slot, calls `setHere` (which re-derives it) and restores the new one. It WAS a NAVIGATION when
// this comment was written -- each session is its own URL, /a/<id> -- so the textarea was a brand new empty
// element and whatever was typed went with the old document. Hence localStorage, keyed per session
// ('loom.draft.' + HERE): a half-written message belongs to the conversation it was being written to, so
// two sessions must not share one slot, and coming back has to find YOUR text rather than the last thing
// typed anywhere. The app panel's memory is NOT here any more: which frame is open is SURFACE state, held
// for one visit in memory only (card t20261025-022128-31f0, `visitApp` in conversation.js).
//
// Written on every keystroke, with no throttle: a draft is a few hundred bytes, and setItem on a string that
// small is not measurable beside the render this page already does on every frame it is pushed.
//
// ON THE PICKER THE SLOT IS ITS OWN ("loom.draft.new"): there is no session yet, and the text has to
// survive leaving the page for one and coming back. What happens when the message is SENT is the
// conversation send() rule, applied by the picker: the words are the session now, so the slot goes.
var DRAFT = "loom.draft." + HERE;
export function saveDraft() {
  try {
    if (inp.value) localStorage.setItem(DRAFT, inp.value);
    // An EMPTY box removes the key rather than storing "": restoring nothing must be the same as never
    // having typed, and an empty string would keep a session you have finished with in storage for ever.
    else localStorage.removeItem(DRAFT);
  } catch { /* no localStorage (private mode, quota, corrupt value): the page works without it */ }
}
/**
 * THE SESSION'S OWN TEXT, PUT BACK IN THE BOX -- a function because the box outlives the session it was
 * written for, now that a switch is a move rather than a load (2026-10-22, card t20261021-041736-11b3). The
 * caller saves the outgoing draft first (`saveDraft` is keyed by `HERE`) and calls this after `setHere`.
 *
 * INTO AN EMPTY BOX ONLY. Nothing else fills it today, and restoring over a more recent draft would destroy
 * the more recent of the two.
 */
export function restoreDraft() {
  if (!inp) return;
  try {
    var draft = localStorage.getItem(DRAFT);
    if (draft && !inp.value) inp.value = draft;
  } catch { /* no localStorage (private mode, quota, corrupt value): the page works without it */ }
}
restoreDraft();
// Grow AND remember, because both belong to every edit -- and killRange edits the box programmatically,
// where 'oninput' does not fire at all.
export function edited() {
  autoGrow();
  saveDraft();
}
if (inp) inp.oninput = edited;
autoGrow();

// THE ONE LINE THAT TELLS THE TWO BUILDS APART. `startRemote` is a no-op in the LOCAL CLIENT, where the
// whole call -- and the function -- is gone from the bytes.
startRemote();

/**
 * THE ACCOUNT LINE, FILLED WHERE THE ACCOUNT IS: the build wrote it with no account in it (one document
 * serves every machine - `tools/client_build.ts` `edgeView`), and only the PLATFORM knows whether this build
 * has one to put there. So the page asks its platform and does not know the difference; the LOCAL CLIENT's hook does
 * nothing because loombot's own page has no account to name, and the RELAY CLIENT resolves the lease it is carrying.
 */
/**
 * THE ACCOUNT ROW NEEDS NO FILLING, AND THAT IS THE CHANGE (owner's ruling, 2026-11-09, card
 * t20261109-232902-a23b). Until today this page asked its platform for the machine's name and wrote it into
 * `<span class="accthost">` - `/apis/server` here, through the tunnel on the edge, whose document is built
 * ONCE for every machine and so could not carry it. THE ROW NO LONGER NAMES THE MACHINE AT ALL: what that
 * span held was an id nobody can act on (the owner's machine answers with a container's hex hostname,
 * `c0c7db018bed`), and WHICH ACCOUNT the machine belongs to is the fact the row exists for - the door
 * beside it. So the request, the short-name rule and the tooltip patch all went with the span, and
 * `platform.machineName()` went with its only caller (`shared/account_line.ts` says where the words went).
 */
// AND NO CALL REPLACES IT: the row is rendered, not scripted - the server writes the state word from the
// same view it writes the dot's class from, so there is nothing for this file to fill in.
