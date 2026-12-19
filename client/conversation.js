// THE CONVERSATION PAGE'S SCRIPT: the tab strip, the app panel, the socket, the render loop and the
// composer. Everything it needs from the panel, from the markdown renderer and from the vendored library
// is an IMPORT at the top of this file now (2026-10-15, where it was one fragment interpolated after
// `PANEL_JS` into the page's script, sharing one scope with it).
// deno-lint-ignore-file no-var no-inner-declarations no-control-regex
// (client/README.md: why these three are off here, and why every other rule is on.)
import {
  authedFetch,
  autoGrow,
  bar,
  contentBase,
  deviceMount,
  edited,
  escLayer,
  escTop,
  forgetSession,
  goneFromPanel,
  HERE,
  hiddenAtBottom,
  hiddenY,
  imeEnter,
  inp,
  keepFocus,
  log,
  logHideRemember,
  menuLayer,
  onPhone,
  pagePath,
  panelApplyFrame,
  panelApplyState,
  panelCurrent,
  panelFirstPaint,
  panelMenuFor,
  panelOpen,
  panelParked,
  panelRedrawRow,
  panelStateOf,
  readerHeight,
  readerNewDocument,
  readerScrollTo,
  readerStick,
  refreshPanel,
  refusalKind,
  restoreDraft,
  saveDraft,
  SESSION_GONE,
  SESSION_NOT_ALLOWED,
  SESSION_SAID,
  setDrawer,
  setHere,
  setPanelTimer,
  setPanelTurn,
  setSessionGo,
  shutMenu,
  socketBase,
  syncBarSpace,
} from "./panel.js";
import { sessionInPath } from "./platform.shared.js";
// **THIS FILE READS NO SEAM COPY SINCE 2026-12-07**: it had one reader - the settings address, to leave a press
// on it to the browser - and the drawer's door carries `#settings` now, so the press is the `#provbtn` id and
// nothing here needs a path (card t20261207-152717-c152).
import * as platform from "./platform.js";
import { BLANK_PIXEL, NL, shownUrl, textNodes } from "./markdown.js";
// WHAT THE DRAFT KEEPS OF A PICTURE, and the four decisions a test can hold without a browser
// (client/draft.js states the whole of it).
import { chipRecord, delBlob, getBlob, loadable, looksOf, putBlob, takenChips } from "./draft.js";

// The SESSION this page IS, read off the URL rather than passed in: the server renders one PAGE for every
// session, so the only thing that distinguishes this tab is its address.
// HERE (the id this page is about, and "new" on the page with no session yet) is in PANEL_JS, because the
// draft slot is keyed on it and BOTH pages key a draft: one derivation, so the two pages cannot disagree.
// ONE TAB PER APP, AND THE STRIP IS PUSHED, NOT POLLED (2026-10-19, card t20261019-213042-a6d0): loombot
// sends `{"event":"apps"}` on the socket this page already holds and `refreshTabs` is what reads it, so a
// tab appears as the app registers rather than a tick later. A PUSH IS ONLY USABLE THROUGH A SOCKET THE
// PAGE ALREADY HOLDS: through any other one it fails silently, which is why the strip waits for this
// socket rather than for a clock.
function tabEl(app) {
  var a = document.createElement("a");
  // THE ID IS WHAT THE URL USES, THE NAME IS WHAT A HUMAN READS, and they differ for exactly one reason:
  // a sub-agent may register an app under a name the root also uses, and both are served
  // (tracking:apps-register-themselves, ruling 4). The fallback to the name is for a page left open across
  // the deploy that deleted the scan, when an entry could still arrive without an id.
  // NO BACKTICKS IN HERE: this script is inside a template literal, so one would end it — the same trap
  // the socket-URL comment below records.
  var id = app.id || app.name;
  appLabels[id] = app;
  // GONE means: this app's CHANNEL IS DOWN. One state, one colour, and no words beside it -- the words
  // that were here, "player gone" and "no player", named loombot's own bookkeeping, and "player" is loom's
  // name for the process playing the app: on a tab it means nothing to the person reading it (Xiaohu,
  // 2026-10-20: he does not see what they mean, and a broken connection showing orange is enough).
  a.className = "tab" + (app.player ? "" : " gone");
  tabEls[id] = a;
  a.href = contentBase() + "/app/" + encodeURIComponent(id);
  var dot = document.createElement("span");
  // TWO STATES, AND BOTH ARE THE CHANNEL'S: up while the app's own server has a socket to loombot, down when
  // it has not. There is no third about the AUDIENCE, and since 2026-10-24 (card t20261024-022904-fb60)
  // there is no audience to ask about: a page is a request that arrives and is answered, so `viewers` is
  // gone from loombot's payload rather than left at a number that could only ever be 0.
  dot.className = "dot " + (app.player ? "up" : "down");
  var name = document.createElement("span");
  // WHOSE app, but only when it is not obvious: two tabs both reading "tally" with nothing to tell them
  // apart is worse than a slightly longer label.
  // THE TITLE WHEN THERE IS ONE, the name when not: a title is the app's own label for itself (loombot
  // registration, display only). textContent, as everything a registration carries: it is never markup.
  name.textContent = labelOf(app) + (app.agent && id !== app.name ? " (" + app.agent + ")" : "");
  // AND THE COUNT LEFT THE TOOLTIP TOO (2026-10-20). It was in the label until Xiaohu asked for a colour
  // instead (2026-09-25), and moving it here left the strip keeping a number for nobody: it is not a
  // warning and nothing acted on it. The number itself is gone now with the browser sockets that produced
  // it (card t20261024-022904-fb60), which is the end of the story rather than a comment about it.
  a.title = tabTip(app, false);
  a.appendChild(dot);
  a.appendChild(name);
  // THE CLICK OPENS IT IN THE PANEL -- and nothing else: on the selected tab it does nothing WHILE THAT APP'S
  // FRAME IS THE APP (openApp's one exception: a frame that has walked away is brought home), and #appclose is
  // what hides the panel (unified-panels (b)). The href STAYS: cmd-click, middle-click and a page whose script
  // broke all still get a real browser tab. A modified click is left to the browser deliberately -- taking
  // cmd-click would break the one habit that opens things in a new tab everywhere else.
  // AND THE CARET STAYS IN THE COMPOSER, as for every top-row control (keepFocus, in PANEL_JS): focus moves on
  // mousedown, the click and the navigation do not, so cancelling it costs nothing a tab does.
  a.onmousedown = (e) => {
    e.preventDefault();
  };
  a.onclick = (e) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    // A PICK IS AN EXIT: the menu is open only to choose, so it shuts on the choice. Before openApp, so the
    // menu is already gone by the time the frame starts loading.
    closeAppMenu();
    openApp(id);
  };
  return a;
}
// What a human reads for an app: its title if it registered one, else its name. Never the id.
function labelOf(app) {
  return app.title || app.name;
}
function drawTabs(apps) {
  var box = document.getElementById("tabs");
  if (!box) return;
  // THE CONTROL EXISTS ONLY WHEN THERE IS SOMETHING BEHIND IT (CSS keys off this): a button labelled "Apps"
  // opening an empty menu is a dead end, and on a phone it would be 60px of the row spent saying nothing.
  document.body.dataset.apps = apps.length ? "some" : "none";
  // AND A MENU WITH NO APPS LEFT IN IT CLOSES. The redraw can empty the strip under an open menu — the last
  // app went away — and what is left would be a rule and two hidden items.
  if (!apps.length) closeAppMenu();
  box.textContent = "";
  tabEls = {};
  var live = {};
  for (var i = 0; i < apps.length; i++) {
    box.appendChild(tabEl(apps[i]));
    live[apps[i].id || apps[i].name] = apps[i];
  }
  // OPENED ONLY ONCE A REDRAW HAS PROVED THE APP EXISTS, and only for a SWITCH. A frame pointed at an app
  // that has since been unmounted is a blank panel with nothing to say why, so the app waits here instead
  // of opening blind. `pendingApp` is set by switchTo from this visit's `visitApp` -- the app this visit
  // had open in the session being arrived at -- and a LOAD sets nothing at all, which is why a reload
  // lands on the conversation.
  if (pendingApp && live[pendingApp]) {
    var want = pendingApp;
    pendingApp = null;
    openApp(want);
  }
  // AND IT FOLDS WHEN THE APP GOES AWAY. The strip can say an app has gone; the panel cannot, because what
  // it would be showing is exactly nothing. THE STRIP IS THIS SESSION'S, so it is witness only for THIS
  // session's frame: a kept frame of another session survives whatever this strip says -- that is the
  // whole difference between a switch (nothing torn down) and an app that has really gone.
  var shownRec = openedKey ? framePool.get(openedKey) : null;
  if (shownRec && shownRec.session === HERE && !live[shownRec.name]) {
    foldApp();
    evictFrame(openedKey);
    openedApp = null;
    openedKey = null;
  }
  // **NEW ASSETS UNDER PAGES THAT ARE ALREADY OPEN, PER FRAME.** A registered app is refined in a loop and
  // a re-registration replaces its bytes (tracking:apps-register-themselves, ruling 3: "do both restart
  // and push new assets"), so the strip is where an open frame learns that what it is showing is stale.
  // Left to a reload it would be the human who noticed, and only if they thought to press it.
  //
  // THE BYTES DECIDE, NOT THE VERSION'S DIRECTION (card t20261025-201529-5968). The strip carries each
  // app's ETag -- loombot's identity of the manifest's bytes -- and a frame whose app's tag has CHANGED is
  // re-pointed, whichever way the version moved: loombot keeps no memory across a restart (ruling 2), so the
  // next life counts from 1 again and an upward move can miss a real change just as a downward one can
  // carry it. Equal bytes give an equal tag across a restart, so unchanged bytes reload nothing. And ONE
  // reload, decided here: a genuine re-registration moves the version AND the tag, and this branch fires
  // once, on the tag.
  //
  // THE VERSION LOGIC IS PER FRAME (card t20261025-165029-f0bb): each record carries the version and the
  // tag its own bytes were loaded at, and a change re-points ONLY that app's frame -- the others, shown or
  // hidden, keep the document they were reading.
  framePool.forEach(function (rec) {
    if (rec.session !== HERE) return;
    var l = live[rec.name];
    if (!l) return;
    if (l.etag !== undefined) {
      if (l.etag !== rec.etag) {
        rec.etag = l.etag;
        if (typeof l.version === "number") rec.version = l.version;
        // THE RE-POINT'S MARKER IS THE TAG ITSELF, not the version: a restart can hand a frame a version
        // it has already shown (?v=1 twice over, for two lives of different bytes), so the address moves
        // exactly when the bytes do. The quotes are the ETag header's form, not the URL's.
        pointFrame(rec, "?e=" + l.etag.replace(/"/g, ""));
      }
      return;
    }
    // AN ANSWER WITH NO ETAG is an older loombot, or an edge still serving the bundle it was released with:
    // the version's direction, exactly as before this card, blind spot and all.
    if (l.version > rec.version) {
      rec.version = l.version;
      pointFrame(rec, "?v=" + rec.version);
    }
  });
  // **A FRAME HOLDING SOMETHING THAT IS NOT ITS APP'S PAGE IS RE-POINTED HERE** (card t20261027-145404-6a9e).
  // The strip is the other announcement a page gets, and the one that arrives when an app has just
  // (re)registered: a frame whose document is an error body, a blank, or a page whose load never completed
  // has no listener to be told anything, so nothing but a fresh document can bring the app back. It is
  // pointed at the version and tag the strip carries NOW, which is the app that exists. A frame whose app is
  // RESTORE ONCE PER LOAD: the apps that were open when the page last unloaded come back (a name that
  // is no longer registered is skipped by restoreOpenApps).
  if (!restoredOnce) {
    restoredOnce = true;
    restoreOpenApps(apps);
  }
  // NOT in the strip is not restored at all — the fold-when-gone branch above already evicts it, which is
  // why there is no list of dead frames to drop at load.
  framePool.forEach(function (rec) {
    if (rec.session !== HERE) return;
    if (!live[rec.name]) return;
    if (!frameIsHome(rec)) repairFrame(rec);
  });
  // THE REVEAL: an app that pushed with the reveal flag set is MOUNTED here, whether or not this browser
  // ever clicked its tab. "The human asked to see this" is something only the APP knows -- loombot cannot
  // tell it from an agent pushing state on its own -- so the app says so on the push
  // (loom/worker/types.ts, AppRegistration.reveal) and this is the only place that acts on it.
  //
  // A HIGH-WATER MARK PER APP, because the flag rides on a registration loombot never clears: what makes a
  // reveal an EVENT is the count moving while this page was watching. The FIRST strip of a visit only
  // takes a baseline, deliberately: a page loaded long after somebody asked for a file must not open it,
  // and neither may the app a session was last seen with. A VISIT STARTS FOLDED (card
  // t20261025-022128-31f0), so the strip a SWITCH draws is a baseline too -- switchTo puts `drewStrip`
  // back to false for it (see there). A count that moves after that baseline is this visit's event.
  //
  // LAST IN THIS FUNCTION, after fold-when-gone and reload-on-new-bytes: a reveal is the decision about
  // what is on screen, so it has the final say over both.
  var reveal = null;
  // A RESTART IS A START. loombot drops a registration with its server and counts the next life from zero, so
  // a mark kept from the first life (2, say) would swallow the restart's 1 and every reveal after it up to
  // the old count. Two ways a new life shows itself here, and both reset the mark: the app LEFT the strip
  // (forgotten below, so it comes back as never-seen), or the count went DOWN between two redraws -- a
  // restart faster than either, which never shows the app gone. The first-strip baseline is untouched: a
  // that has not drawn a strip yet still reveals nothing.
  for (var gone in revealSeen) {
    if (!live[gone]) delete revealSeen[gone];
  }
  for (var k = 0; k < apps.length; k++) {
    var rid = apps[k].id || apps[k].name;
    var n = apps[k].reveal || 0;
    var seen = revealSeen[rid];
    if (seen !== undefined && n < seen) seen = undefined;
    revealSeen[rid] = n;
    // One panel, so the last reveal in a redraw wins: two apps asking at once is two agents talking over
    // each other, and there is no honest way to show both.
    if (drewStrip && (seen === undefined ? n > 0 : n > seen)) reveal = rid;
  }
  drewStrip = true;
  if (reveal !== null) revealApp(reveal);
  // LAST, so the strip just rebuilt shows what the branches above left on screen: a fold-when-gone, a
  // restore or a reveal each already marked it, but the tabs they marked may be the ones this redraw replaced.
  markTabs();
}
// THE TAB YOU ARE LOOKING AT LOOKS SELECTED -- the app mounted in the panel, and only while the panel is on
// screen. LOADED is not SHOWING (see openedApp): a folded panel keeps its frame, and marking its tab would
// say you are looking at something you are not. At most one, and called by every path that changes what is
// on screen -- openApp (open, switch, unfold, reveal), foldApp, and the redraw -- so it moves at once rather
// than on the next redraw.
//
// **ONE MARKER, AND IT IS THE ATTRIBUTE** (card t20261021-063446-f637). This used to set a "here" class AND
// aria-current, with the background on the class -- so "the current one" was drawn differently in each of the
// three menus. It is aria-current alone now, and shared/theme.ts gives [aria-current="true"] the accent band,
// which is the same answer the row menu and any menu added later get. The class is gone rather than left
// unstyled: a class nothing reads is a second answer waiting to be believed.
function markTabs() {
  for (var tid in tabEls) {
    var t = tabEls[tid];
    var on = tid === openedApp && appShowing();
    if (on) t.setAttribute("aria-current", "true");
    else t.removeAttribute("aria-current");
    if (appLabels[tid]) t.title = tabTip(appLabels[tid], on);
  }
  // AND THE BUTTON SAYS WHICH APP IS ON SCREEN. That is the whole reason the row can afford one control
  // instead of a tab each: the answer to "what am I looking at" is in the label, not in which of n
  // equal-looking tabs is tinted. With none on screen it says "Apps", which is what the menu then offers.
  var lab = document.getElementById("appmenulabel");
  var btn = document.getElementById("appmenubtn");
  var name = openedApp && appShowing()
    ? ((appLabels[openedApp] && labelOf(appLabels[openedApp])) || openedApp)
    : null;
  if (lab) lab.textContent = name || "Apps";
  // The accessible name and the tooltip carry the same fact: a screen reader gets "Apps: viewer", not a bare
  // "Apps" that would be the same string whatever is open.
  if (btn) {
    var says = name ? "Apps: " + name : "Apps";
    btn.title = says;
    btn.setAttribute("aria-label", says);
  }
}
// THE TOOLTIP NAMES THE APP and says what a click does. A tab's label is the app's TITLE when it has one --
// the file viewer's is just the file -- so which app a tab belongs to is here, one hover away:
// "viewer -- README.md \u00b7 on screen". The selected tab says it is on screen, because clicking it does
// nothing while the frame IS that app: #appclose hides the panel (unified-panels (b); the one exception, a
// frame that has walked away, is openApp's -- a click then loads the app again rather than doing nothing).
// THE VIEWER COUNT IS OUT (Xiaohu, 2026-10-20). It moved from the label into THIS string on 2026-09-25 and
// now it is nowhere on a tab: the strip draws the channel, and says nothing about the audience.
function tabTip(app, on) {
  var who = app.title && app.title !== app.name ? app.name + " \u2014 " + app.title : app.name;
  return who + (on ? " \u00b7 on screen" : " \u00b7 click to show");
}
async function refreshTabs() {
  // NO SESSION, NO TAB STRIP: `/` is the picker (`HERE === "new"`), and `/a/new/apps` was a 404 on every
  // picker load — a request nobody could answer, made by the one page that has no apps to name.
  if (HERE === "new") return null;
  // **THE ANSWER BELONGS TO THE SESSION THAT ASKED FOR IT.** A switch moves HERE, and a read already in the
  // air answers about the session just LEFT — a list that says this session has no apps. Drawing it after
  // the switch is not a stale picture: `drawTabs` would delete every reveal mark (the apps are "gone") and
  // set `drewStrip`, so the ARRIVING session's own strip then reads as a reveal and mounts an app into a
  // conversation nobody opened it in. MEASURED on the relay, about one run in three, on the card this
  // guards (t20261025-022128-31f0): coming back to a session whose frame had been folded found it open.
  // A stale answer is dropped, and the strip it would have drawn is the one already on screen.
  var forHere = HERE;
  try {
    var res = await authedFetch("/session/" + encodeURIComponent(forHere) + "/apps");
    // Same reasoning as the panel's own read: a 401 is a lost cookie, and authedFetch renews the session
    // rather than letting one more read fire another navigation to the door. A NULL is therefore the page
    // LEAVING — there is nothing to say about a session to a document that is being replaced.
    if (res === null) return null;
    // **A REFUSAL IS NOT AN EMPTY LIST, AND IT IS NOT NOTHING** (card t20261106-181205-staletab). This was
    // `if (r.ok && forHere === HERE) drawTabs(...)`: every answer that was not a list — a 404 for a session
    // the machine no longer has, a 403, a 5xx — was dropped on the floor, so the strip kept whatever it had
    // and the tab was never removed. What the status says about the SESSION is the server's answer and is
    // read here (`refusalKind`), and the one caller that opened a socket on the strength of this arriving
    // is told as well: `switchTo` connects once and drops, which is what its own silence relies on.
    var kind = refusalKind(res.status);
    if (kind !== null) {
      var said = "";
      try {
        said = String(await res.text()).replace(/\s+/g, " ").trim();
      } catch { /* a body this page cannot read is the status's job, which it has already done */ }
      var refusal = { kind: kind, said: said };
      pageRefused(forHere, refusal);
      return refusal;
    }
    var r = await res.json();
    if (r.ok && forHere === HERE) drawTabs(r.apps);
  } catch { /* a failed read leaves the last good strip up, exactly as the panel does */ }
  return null;
}
// THE APP PANEL. One app at a time. A tab opens or switches to its app and does nothing else; #appclose, at
// the top row's right end, is the one control that hides it (unified-panels (b); it only FOLDS -- the id
// says close for the tests' sake, the label says hide, because the app keeps running), and the top row is never
// covered, so on a phone -- where the panel covers the conversation -- the way back is always in view.
var appFrames = document.getElementById("appframes");
// ONE FRAME PER OPEN APP, CREATED ON FIRST OPEN AND KEPT (card t20261025-165029-f0bb). Used to be one
// iframe here, and every switch REPOINTED it -- destroying the previous app's document and loading the
// target from scratch, so a switch was a reload AND a refetch, and the flash Xiaohu reported was the
// app's page painting nothing while it started over. Now this is a pool: one iframe per open app, each
// holding its own document, its own storage-backed read (the page contract, rule 8) and its own version
// stamp, and a switch only swaps which one is displayed. A hidden frame is not dead weight: it is still
// told loom/app-changed (one postMessage, below), so it re-reads on its own and comes back FRESH -- a
// switch never has to refresh anything. THE BILL IS MEMORY ONLY: six documents at most (APP_FRAME_CAP),
// the least-recently-shown evicted, and an eviction is a real unload. There is no socket budget anywhere
// -- an app page is fetch-first; the ONE socket is this page's, and it fans out.
var framePool = new Map();
// THE POOL KEY NAMES ONE DISPLAY OF ONE APP: the session it was opened in, and the app. Two sessions can
// each hold an app of one name, and those are two documents, not one.
function appKey(session, name) {
  return session + "/app/" + name;
}
// LOADED is not SHOWING. Folding leaves every frame loaded so unfolding is instant, so the app in the
// shown frame and the app on screen are two different questions -- these two names keep them apart.
var openedApp = null;
// THE POOL KEY OF THE APP ON SCREEN, and not the same question as openedApp: openedApp is a NAME, and
// two sessions can hold an app of one name. Null whenever openedApp is.
var openedKey = null;
// WHICH SESSION THE APP ON SCREEN BELONGS TO, and it is not the same question as HERE. A switch moves HERE
// to the session it is going to BEFORE it folds the one it is leaving, so a fold that wrote the surface
// record under HERE would mark the ARRIVING session folded -- exactly the one switchTo is about to read.
// Set by openApp, the one place that knows which session the panel is actually showing; cleared by foldApp,
// which is the one place that stops showing it. Null means the panel is showing nothing, so no session's
// frame is folded by a fold that is really some other session leaving.
var appOwner = null;
// id -> its last entry in the strip: its version for openApp, its title for the tab's tooltip.
var appLabels = {};
// id -> its tab element in the strip as last drawn, for markTabs. Replaced whole by every drawTabs.
var tabEls = {};
// WHICH APP EACH SESSION'S FRAME HAS OPEN IN THIS DOCUMENT -- THE SURFACE HALF of the panel (card
// t20261025-022128-31f0). A visit BEGINS with every frame folded, so this starts empty and is never
// written to any storage: a reload, a second tab, tomorrow are all new visits and all begin here.
//
//   absent     never opened in this visit, so folded
//   "viewer"   this visit put it on screen (a press, or a reveal)
//   null       the person folded it here, and that is how the rest of the visit finds it
//
// KEYED BY SESSION, because a switch is not a put-away: leaving one session and coming back has to find
// its frame as it was left. What the APP remembers (the board's `showing`, the viewer's file) is the other
// half and is DURABLE -- it lives in the app's own document, and this map never touches it.
var visitApp = Object.create(null);
// THE APP A STRIP SHOULD OPEN ONCE IT HAS PROVED THAT APP STILL EXISTS. Set by switchTo alone, from
// `visitApp`: a load sets nothing, because a visit begins on the conversation.
var pendingApp = null;
// THE REVEAL HIGH-WATER MARK: served id -> the reveal count this page has already acted on. Per PAGE and
// not per app, because "has this browser seen that reveal" is a fact about this browser; loombot only counts.
var revealSeen = {};
// Whether a strip has been drawn at all. The first one is a baseline and never reveals -- see drawTabs.
var drewStrip = false;
try {
  var savedW = parseInt(localStorage.getItem("loom.appw"), 10);
  if (savedW > 0) document.body.style.setProperty("--appw", savedW + "px");
} catch { /* no localStorage (private mode, quota, corrupt value): the page works without it */ }
function appShowing() {
  return document.body.dataset.app === "on";
}
function foldApp() {
  // WHETHER THE PANEL WAS ON SCREEN, read BEFORE the fold below. A fold is the conversation COMING BACK --
  // the log was display:none behind the panel -- while a call that arrives with the panel ALREADY folded
  // hid nothing at all. The scroll at the end of this function turns on that difference: drawTabs folds
  // an app that has gone from the strip, and on a phone the log was on screen the whole time.
  var wasShowing = appShowing();
  document.body.dataset.app = "off";
  // A FOLD IS REMEMBERED AS FOLDED: the app stays selected and mounted, and a reload must not put it back
  // on screen (Xiaohu, 2026-10-27: a refresh always brought the app back).
  saveOpenApps(false);
  // THE COMPOSER WAS OFF SCREEN ON A PHONE AND IS BACK: the guards above stop a measurement of nothing from
  // being WRITTEN while the panel is up, and this is what recomputes the two numbers that depend on the bar
  // — before the scroll below, which uses scrollHeight and would otherwise scroll to a height that is about
  // to change. Twice, because the second pass catches the keyboard collapsing, which on iOS lands after the
  // tap that folded the panel.
  remeasureComposer();
  // THE CONVERSATION COMES BACK WHERE THE READER LEFT IT. It used to come back at the bottom, with two
  // bugs behind that rule, both reported from a phone:
  //
  //   1. 2026-09-30 -- a box that is not rendered has NO scroll position (on a phone #log is display:none
  //      behind the panel, web_shell_css.ts), so a real fold brought the person back at the TOP of a long
  //      conversation. For a reader who was at the live edge when the log went away, the bottom is the
  //      only position that means anything, and that is the case kept below.
  //   2. 2026-10-09 -- "every few seconds the history jumps back to the end and I have to scroll up
  //      again". On a phone only, which is what this line is: drawTabs calls foldApp when an app that was
  //      selected has gone from the strip (drawTabs folds it, below), and by then the panel is
  //      ALREADY FOLDED -- the log was on screen the whole time and the reader was up in the history. The
  //      unconditional bottom scroll was a jump with nothing behind it, once per redraw in which that app
  //      was missing. The guard is wasShowing: a call that hides nothing moves nobody.
  //
  // AND THE READER'S PLACE COMES FROM BEFORE THE HIDE (logHideRemember, called from openApp, in PANEL_JS):
  // the log has no scroll position while it is hidden, so the only honest reading of "where were they" is
  // the one taken while it was still on screen. A reader who was UP in it is put back at that offset; a
  // reader with no offset to come back to (hiddenY 0: nothing scrollable above them) is left alone.
  //
  // DESKTOP IS UNTOUCHED: there the log never left, and scrolling on a fold would yank a reader who was
  // up in the history.
  if (onPhone() && wasShowing) {
    if (hiddenAtBottom) {
      readerScrollTo(readerHeight());
    } else if (hiddenY > 0) readerScrollTo(hiddenY);
  }
  // AND THE OPEN-IN-A-NEW-TAB LINK GOES WITH THE SELECTION (markTabs), so it never points at an app that is
  // not on screen -- the redraw folds through here when an app disappears (see drawTabs).
  markTabs();
  // THE FRAME KEEPS ITS SRC, which is the only thing that makes a fold worth having over a close: unfolding
  // costs nothing. The price is worth stating plainly -- a folded app stays CONNECTED, so it still counts
  // as a viewer, and the agent is told someone is watching a panel nobody can see.
  // THE SURFACE RECORD IS THE OWNER'S, NOT HERE'S: a switch has already moved HERE to the session it is
  // going to. What a fold means is "the session whose app was on screen has it folded, in this visit", and
  // appOwner is the only record of which session that is. A fold with NOTHING on screen records nothing
  // -- which is exactly what a SWITCH does (it clears appOwner first): leaving a session is not a
  // put-away, and coming back to it must find the frame the way it was left.
  if (appOwner) {
    visitApp[appOwner] = null;
    appOwner = null;
  }
}
function appUrl(id) {
  // Trailing slash on purpose -- /app/<id> is a 301 to /app/<id>/, and a redirect inside a frame is a
  // wasted round trip on every open.
  // THE PAGE'S OWN MOUNT, so a prefixed page keeps its device: `base` is `/session/<id>` where loombot serves
  // this page and `/server/<device>/session/<id>` where the edge does, and the app frame is a frame of THIS page.
  return contentBase() + "/app/" + encodeURIComponent(id) + "/";
}
// THE FRAME POOL'S VERBS. One record per open app: the element, the session and app it was opened for,
// the ENTRY ADDRESS the panel put it at (frozen at creation -- appUrl() spells THIS page's mount, and a
// frame of another session must be judged against ITS OWN address, never the one it is being visited
// from), and the version and the ETAG its bytes were loaded at (card t20261025-201529-5968: the tag is
// what a redraw compares -- see drawTabs).
//
// THE MAP'S ORDER IS THE LRU ORDER: touchFrame re-inserts on every SHOW, so the first key is always the
// least-recently-SHOWN display -- the one an eviction takes when a seventh app is opened.
var APP_FRAME_CAP = 6;
var restoredOnce = false;

function frameOf(key) {
  return framePool.get(key) || null;
}

// FIRST OPEN: build the frame, remember what it is, and hang it in the container hidden -- the caller
// shows it. NO SANDBOX ATTRIBUTE, and that is a decision stated here rather than an omission.
//
// IT CARRIED ONE UNTIL 2026-11-06 -- "allow-scripts allow-forms allow-same-origin allow-downloads" -- and
// Chrome said what that adds up to in the owner's console on EVERY app open: "An iframe which has both
// allow-scripts and allow-same-origin for its sandbox attribute can escape its sandboxing." MEASURED in
// headless Chrome (the repo's own driver) against exactly that attribute, from inside the app's document:
// `parent.document.body.textContent` returned the panel's own text, and
// `frameElement.removeAttribute("sandbox")` SUCCEEDED -- the frame's next document then loaded with no
// sandbox at all, and behaved identically. So the token list bought four accident-guards (a top-level
// navigation, a popup, a modal, a plugin) and no protection at all against an app that meant it: three
// lines reached this page's DOM and took the attribute off. A sandbox its own document can remove is a
// false promise, and a warning that says so on every open is the browser doing its job.
//
// AND IT CANNOT BE TIGHTENED HERE -- the other half, measured in the same run. Real isolation means
// dropping same-origin, and then an app loses FOUR things it uses today:
//
//   document.cookie      the session cookie, readable from inside the frame ("sid=abc") today; a
//                        SecurityError after, so every authed same-origin read an app makes is gone
//   localStorage         SecurityError: the page contract's storage-backed read (rule 8) is how an app
//                        comes back instantly, and how the board keeps the row it was reading
//   its own data fetch   ONE fetch to `__event` under the app's own address is the whole wire an app talks
//                        over. 200 today; an opaque origin makes it a CORS request with `Origin: null`, and
//                        loombot serves no Access-Control-Allow-Origin, so it is a TypeError
//   this panel's reads    frameIsHome below reads `contentWindow.location.pathname`, which is a
//                        SecurityError across an opaque frame -- and the tab that is the way home is built
//                        on that read
//
// Putting those over postMessage is not a flag: it is a handshake per capability AND CORS headers on every
// app route -- the app platform rewritten. So the frame is FIRST-PARTY CONTENT and says so: there is no
// isolation here, by design. What keeps model-authored markup out of this page's renderer is that an app is
// a separate DOCUMENT (web_test.ts fails the build if this page ever builds markup from model output), and
// that is load-bearing either way. Real isolation has ONE step left, tracked in shared/web_page_html.ts
// beside #appframes: serve an app from its OWN ORIGIN.
//
// The price, stated rather than hidden: an app frame can reach this page's DOM and this page's socket, and
// a popup or a top-level navigation from inside an app is no longer blocked BY THE BROWSER. Nothing here
// relies on either being blocked (no app page in this tree calls window.open), and the test that pinned
// the attribute's shape now pins its ABSENCE -- tests/web_test.ts.
function makeFrame(key, name, version, etag) {
  var el = document.createElement("iframe");
  el.title = "app";
  el.setAttribute("data-app", name);
  el.setAttribute("data-session", HERE);
  el.hidden = true;
  var rec = { el: el, name: name, session: HERE, home: appUrl(name), version: version, etag: etag };
  framePool.set(key, rec);
  appFrames.appendChild(el);
  return rec;
}

// THE ONE PLACE A FRAME IS POINTED AT ITS APP -- and since this pool, the only times it ever is: the
// frame's first open, a frame that WALKED OFF being brought home, and a version move.
// **EVERY ASSIGNMENT LOADS, EVEN OF THE IDENTICAL STRING** (headless Chrome, 2026-10-09, against the frame
// every app was served in then -- one with the sandbox attribute makeFrame no longer sets), which is why a
// switch reaches for this never: handing an element the URL it already
// holds would reload it and drop the app's document -- exactly the flash this pool exists to end.
function pointFrame(rec, query) {
  platform.assetUrl(rec.home + (query || "")).then(function (u) {
    rec.el.src = u;
  }, function (e) {
    showFrameRefusal(e, rec);
  });
}

// A FRAME THAT HAS NO APP DOCUMENT IS POINTED AT ITS APP AGAIN -- and ONCE PER IDENTITY, which is what
// keeps a repair from becoming a reload loop (card t20261027-145404-6a9e). A document that is an error
// body, a blank, or a page that never finished loading cannot be told anything, so the only way back is a
// fresh document; but a page that is simply an OLD one (no page contract in it, so no `window.loomApp`)
// would be re-pointed by every announcement and never settle. So: the address we would send it to is
// remembered, and the same address is tried once. A new registration moves the version or the tag, and
// that is a new address and one more try -- never a storm.
function repairFrame(rec) {
  var query = "?v=" + (rec.version || 0) +
    (rec.etag ? "&e=" + String(rec.etag).replace(/"/g, "") : "");
  if (rec.repaired === query) return;
  rec.repaired = query;
  pointFrame(rec, query);
}

// THE DISPLAY SWAP, and the whole of what a switch does now: hide every frame, show this one. Nothing is
// re-pointed, so nothing reloads and nothing refetches -- and the frame that appears is exactly the
// document the person left, kept current by the loom/app-changed posts it kept receiving while hidden.
function showFrame(rec) {
  framePool.forEach(function (r) {
    r.el.hidden = r !== rec;
  });
}

// MARK THE DISPLAY AS JUST SHOWN -- the LRU's whole bookkeeping, one re-insertion.
function touchFrame(key) {
  var rec = framePool.get(key);
  if (!rec) return;
  framePool.delete(key);
  framePool.set(key, rec);
}

// A REAL UNLOAD: the element leaves the document, and the browser destroys the app's document with it --
// its state and its reads in flight. What survives is what always survived a reload: the app's own
// storage-backed read (the page contract, rule 8), so a frame built again paints where it was. This is
// the one way a frame ever goes away short of the page dying, and the pool is what decides it: the cap,
// or an app that has gone from the strip.
function evictFrame(key) {
  var rec = framePool.get(key);
  if (!rec) return;
  framePool.delete(key);
  appFrames.removeChild(rec.el);
}

// THE MEMORY CAP. A seventh open evicts the least-recently-shown display -- never the one on screen,
// which was just touched and is therefore last in the map. (Ordered by ATTENTION, not open-time: the one
// LRU loombot ever ran taught that lesson -- loombot/registry.ts -- and this cap pays it forward.)
function lruTrim() {
  while (framePool.size > APP_FRAME_CAP) {
    var oldest = framePool.keys().next().value;
    if (oldest === openedKey) break;
    evictFrame(oldest);
  }
}

// IS THE FRAME STILL WHERE THE PANEL PUT IT? The one thing this page can know about a document it cannot
// hear from, and the question the selected tab now turns on: an app can navigate ITSELF -- a form submit
// (nothing stops a submit), a location write in the app's own code, a second page of a multi-page app --
// and a panel showing a frame that is no longer the app had no way back (board card t20261009-191431-65a0;
// 6176 closed only OUR side, the href).
//
// READ FROM THE FRAME'S OWN WINDOW, ONCE, at the moment the answer decides something -- and NOT a history
// state machine: nothing is pushed, nothing is remembered between clicks, and there is no marker to keep in
// step with a document this page does not own.
//
// An app is served by loombot and is therefore SAME-ORIGIN, which is what makes this readable at all. The
// other case is not an error to swallow: reading a location on ANOTHER origin THROWS, and a document from
// another origin is exactly a frame that is not the app we put here.
function frameIsHome(rec) {
  var w = rec && rec.el.contentWindow;
  // NO WINDOW TO ASK is not a frame that left: the frame has not loaded yet -- or this is a rig with no
  // browser in it -- and the panel only ever points this frame at an app.
  if (!w) return true;
  try {
    // A location-less window is the same nothing: there is no document to have walked off. Both reads are
    // INSIDE the guard because either can be the one that throws. AGAINST THE FRAME'S OWN ENTRY ADDRESS
    // (rec.home), never appUrl() live: appUrl spells THIS page's mount, and the frame being asked about
    // may belong to the session just left -- a switch must not read a kept frame as a walked-off one
    // because the mount it is judged from has moved.
    // **THE MOUNT'S SPELLING IS NOT THE FRAME'S BUSINESS** (Xiaohu, 2026-10-27): the same app is at
    // `/session/<id>/app/<name>/` on the machine and at `/server/<device>/session/<id>/app/<name>/` at the edge,
    // so an
    // exact string compare against the address this record was BORN at says "walked off" for every
    // re-show over the relay - a reload and a flash, which is exactly what he saw there and not here.
    // What "still at its entry" means is the app's own tail: /app/<name>, with or without a slash.
    if (!w.location || !w.location.pathname) return false;
    var here = String(w.location.pathname).replace(/\/+$/, "");
    var tail = "/app/" + encodeURIComponent(rec.name);
    if (!(here === rec.home.replace(/\/+$/, "") || here.slice(-tail.length) === tail)) return false;
    // **AND IT HAS TO BE THE APP'S PAGE, NOT A BODY loombot SENT IN ITS PLACE** (card t20261027-145404-6a9e).
    // With the app gone, a request for its address is answered "no such app" AT THAT ADDRESS — same
    // pathname, a text body, no page — so the check above cannot tell the two apart, and THIS is the frame
    // Xiaohu saw: nothing at all, not even the navigation bar, because the viewer's header and menu are
    // markup inside a document that never arrived. Every app page has the page contract spliced into it
    // (`loombot/routes.ts` appPageSnippet), and its first line defines `window.loomApp`; an error body
    // defines nothing. So the absence of that one mark is the honest answer to "is there a document here",
    // and it is the same question the walked-off case asks.
    if (!w.loomApp) return false;
    // **AND IT HAS TO BE THE BYTES THAT TAG NAMES** (card t20261027-145404-6a9e). The record's `etag` is
    // born from the strip — it says what the APP is, not what this frame actually loaded — so a browser
    // holding an older document for the same address makes the two books disagree, and nothing else could
    // see it: equal bytes give an equal tag, so the strip's reload rule fires and finds nothing to do,
    // while the document in the frame is a page from before the handlers a person is pressing. The page
    // reports the tag it was built from (`loomApp.built`, spliced by loombot), so the question is asked of
    // the DOCUMENT. Absent on either side is an older loombot, or a page served before this existed, and then
    // the marker above is the whole answer -- the panel does not invent a mismatch it cannot prove.
    // **THE TAG IS NOT THIS FUNCTION'S TO JUDGE** (card t20261028-?, Xiaohu 2026-10-27: hiding the panel
    // and opening it again FLASHED, while switching between apps did not). Market: the strip owns "the app's
    // bytes moved" (drawTabs re-points on a moved etag); this path runs on every RE-SHOW of an app that is
    // already selected, and asking the document for a byte identity made every re-show a reload whenever
    // the two spellings disagreed - two owners of one repair. What is asked here is only what a re-show
    // needs: is there an app page in this frame, and is it still at its entry address.
    return true;
  } catch {
    // CROSS-ORIGIN, WHICH IS ITSELF THE ANSWER.
    return false;
  }
}
/**
 * WHAT THE PANEL SHOWS WHEN IT CANNOT GIVE A FRAME A REAL ADDRESS (card t20261024-022904-fb60).
 *
 * A SENTENCE IN THE FRAME'S OWN PLACE, and that is the whole of the fallback: there used to be a `blob:`
 * document here, which is a frame with an opaque origin — nothing inside it resolves, an app's own script
 * never runs, and what a person sees is a panel that looks broken rather than a browser that cannot carry
 * one. `assetUrl` refuses instead of producing that, and this is where the refusal is said.
 *
 * `srcdoc` and not a second request: the words are ours and there are no bytes to fetch. It is a document
 * of THIS page's origin, no more and no less -- an app frame's standing, which carries no sandbox either
 * (makeFrame above).
 */
function showFrameRefusal(e, rec) {
  var why = String((e && e.message) || e || "this app cannot be shown here");
  rec.el.removeAttribute("src");
  rec.el.srcdoc = '<!doctype html><meta charset="utf-8">' +
    '<body style="margin:0;padding:24px;font:14px/1.5 system-ui,sans-serif;color:#ddd;background:#11131a">' +
    "<p>" + why.replace(/[&<>]/g, function (c) {
      return c === "&" ? "&amp;" : c === "<" ? "&lt;" : "&gt;";
    }) + "</p></body>";
}

// WHICH APPS ARE OPEN, KEPT ACROSS A REFRESH (2026-10-27, Xiaohu: '刷新页面后 tab 就隐藏了').
// The frame pool is memory -- a refresh cleared it and the app had to be opened again from Apps.
// The list is the app NAMES still open plus the one on screen; a name that is no longer registered
// is skipped on restore, so a dead app cannot resurrect a tab.
function saveOpenApps(shown) {
  var onScreen = typeof shown === "boolean" ? shown : appShowing();
  try {
    var apps = [];
    framePool.forEach(function (r) {
      if (r.session === HERE) apps.push(r.name);
    });
    // **A FOLDED PANEL RESTORES FOLDED** (Xiaohu, 2026-10-27: a refresh always brought the app back on
    // screen). `openedApp` is which APP is selected, and it survives a fold - the person hid the panel,
    // they did not close the app - so the saved "on screen" is what appShowing() says, not openedApp.
    sessionStorage.setItem(
      "loom.apps." + HERE,
      JSON.stringify({ v: 2, apps: apps, opened: onScreen ? openedApp : null }),
    );
  } catch { /* a full store costs the restore, never the panel */ }
}
function savedOpenApps() {
  try {
    return JSON.parse(sessionStorage.getItem("loom.apps." + HERE) || "null");
  } catch {
    return null;
  }
}
function restoreOpenApps(apps) {
  var saved = savedOpenApps();
  // AN OLDER CLIENT'S RECORD IS NOT THIS ONE'S (`v`): before 2026-10-27 the value could not say folded from
  // shown, so honouring it brought an app back that the person had folded away.
  if (!saved || !saved.apps || saved.v !== 2) return;
  var live = {};
  for (var i2 = 0; i2 < apps.length; i2++) live[apps[i2].id || apps[i2].name] = true;
  for (var j = 0; j < saved.apps.length; j++) {
    if (live[saved.apps[j]]) mountApp(saved.apps[j]);
  }
  // A FOLD STAYS FOLDED: the apps are mounted, and only a saved `opened` is put on screen.
  if (saved.opened && live[saved.opened]) openApp(saved.opened);
}

function openApp(id) {
  var name = id;
  // THE THREE FACTS THIS FUNCTION'S WHOLE SHAPE TURNS ON: which DISPLAY of which app this is (the key --
  // two sessions can hold an app of one name, and those are two documents), whether it is the one already
  // on screen, and whether THAT display's frame is still where the panel put it (frameIsHome, per frame).
  // A SWITCH needs no second opinion about the frame -- it is not pointing at anything anyway.
  var key = appKey(HERE, name);
  var rec = frameOf(key);
  var same = openedApp === name && openedKey === key;
  var home = !same || frameIsHome(rec);
  // THE SELECTED TAB DOES NOTHING (unified-panels (b)): the app is already on screen and IS the app, so
  // there is nothing to do -- #appclose is what hides the panel.
  //
  // **UNLESS THE FRAME HAS WALKED AWAY**, and then this SAME click is the way home: the tab is the control
  // that already means "show me this app", and a frame that is not the app is the one thing a person
  // looking at the panel would click it about. The BROWSER can undo such a navigation -- a frame navigation
  // is one joint-history entry, so top-level history.back() brings the app back (measured, 6176) -- but the
  // panel offers no Back and, until this, no reload either: a way out was a second browser tab -- loombot's own
  // ↗ item until it was deleted (2026-10-24), and still a cmd-click on a tab row -- and this same click is
  // now the whole of it.
  if (same && rec && home && appShowing()) return;
  if (!same) {
    openedApp = name;
    openedKey = key;
  }
  // THE ONE LOAD, PER FRAME, and the conditions are the shape above. A SWITCH points NOTHING: the target
  // display's frame already exists -- kept, exactly the document the person left -- so showing it is the
  // whole of the switch. A frame is built and pointed once, on first open; the app already selected is
  // pointed only when its OWN frame is not there any more (evicted while folded -- the cap's price, and
  // the storage-backed read is what the new document paints) or has WALKED OFF, and the walked-off case
  // is the selected tab's one exception: the same click that "does nothing" is the way home.
  if (!rec) {
    // FIRST OPEN. The record is born at the strip's version AND its tag, so a re-registration AFTER this
    // shows up as a change in drawTabs and reloads this frame and no other (card t20261025-201529-5968).
    rec = makeFrame(
      key,
      name,
      (appLabels[name] && appLabels[name].version) || 0,
      appLabels[name] && appLabels[name].etag,
    );
    pointFrame(rec);
  } else if (!home) {
    // A frame that walked off is brought home. NO LEAVING NOTE and no history write: the app is not being
    // left -- what unloads is the frame that walked off, the app's own sub-page, which reconnects as the
    // entry page or a document with nothing in it at all.
    pointFrame(rec);
  }
  touchFrame(key);
  showFrame(rec);
  saveOpenApps(true);
  // WHERE THE READER IS, TAKEN BEFORE THE LOG GOES BEHIND THE PANEL: on a phone this is the last moment
  // at which the log has a scroll position at all. foldApp is the other end of it.
  logHideRemember();
  document.body.dataset.app = "on";
  // THE SESSION THIS PANEL IS NOW SHOWING, recorded where the panel actually opens: this is the only place
  // that knows it, and foldApp needs it later when HERE may already be another session.
  appOwner = HERE;
  // AND THIS VISIT REMEMBERS WHAT IT IS SHOWING, per session, in memory and nowhere else (see `visitApp`):
  // what a reload must NOT find, and what a switch away and back must.
  visitApp[HERE] = name;
  markTabs();
  // AND THE CAP IS PAID LAST: the pool now holds at most six documents -- the seventh's least-recently
  // shown rival gone, the one on screen never it.
  lruTrim();
}
// **MOUNTING IS NOT SHOWING** (card t20261028-033140-b374). openApp does both, which is right for every
// other caller and wrong for exactly one: the restore above. A record with `opened: null` is a person who
// pressed Hide, so a reload must bring back the FRAME and not the screen — and a restore routed through
// openApp put the panel back on screen on every refresh. Measured in a real Chrome against the real panel
// page (test/browser-test/panel_fold_reload_repro.ts): with the record {v:2, apps:["viewer"], opened:null},
// the reload landed with data-app "on", one visible frame drawing the file, and the app's own reveal
// unchanged at 1 — so nothing about it was the reveal rule. makeFrame already hangs a new frame HIDDEN, so
// the mount half is the build and the point and nothing else: no showFrame, no `data-app`, and no
// saveOpenApps(true) to overwrite the record that said folded.
function mountApp(id) {
  var key = appKey(HERE, id);
  if (frameOf(key)) return;
  var label = appLabels[id];
  pointFrame(makeFrame(key, id, (label && label.version) || 0, label && label.etag));
}

// REVEAL -- "put this in front of me". Both go through openApp, and they are kept apart because the one
// thing a reveal must never do is close the app the human just asked for, and that is worth a name. An app
// already mounted and showing IS the answer.
//
// UNFOLDING IS THE OTHER HALF, and the gap it closes: a folded panel kept its frame loaded, so a workers.viewer.show()
// after a fold changed bytes nobody could see. openApp does not touch src when the app is unchanged, so
// coming through here unfolds onto the assets the reload branch above has already pointed the frame at.
//
// IT TAKES NO KEYBOARD FOCUS: nothing here calls focus(), on purpose. The caret stays in the composer --
// the same rule every top-row control cancels mousedown for -- because a panel that grabbed the caret
// would make asking to see a file eat the next thing you typed.
function revealApp(id) {
  if (openedApp === id && openedKey === appKey(HERE, id) && appShowing()) return;
  openApp(id);
}
// DRAG TO RESIZE, with setPointerCapture because the pointer crossing the IFRAME would otherwise end the
// drag: events inside a frame never reach the parent document, so a plain move handler goes deaf the moment
// you drag over the app itself. Capture keeps them arriving.
var appGrip = document.getElementById("appgrip");
if (appGrip) {
  appGrip.onpointerdown = (e) => {
    e.preventDefault();
    try {
      appGrip.setPointerCapture(e.pointerId);
    } catch { /* the pointer is already gone: the drag goes on uncaptured */ }
    var w = null;
    appGrip.onpointermove = (ev) => {
      // Clamped at BOTH ends, so a drag cannot leave either the app or the conversation too narrow to use
      // and with no way back.
      w = Math.max(320, Math.min(Math.round(innerWidth - ev.clientX), innerWidth - 360));
      document.body.style.setProperty("--appw", w + "px");
    };
    appGrip.onpointerup = () => {
      appGrip.onpointermove = null;
      appGrip.onpointerup = null;
      if (w) {
        try {
          localStorage.setItem("loom.appw", String(w));
        } catch {
          /* no localStorage (private mode, quota, corrupt value): the page works without it */
        }
      }
    };
  };
}
// keepFocus LIVES IN client/panel.js, with the rest of the chrome, because the home page needs it too
// and loads PANEL_JS alone. The controls below use it, which is the point decision 7 turns on: web.ts inlines
// PANEL_JS and PAGE_JS into ONE module script, so a name either of them declares is visible to both.
// (Nothing here runs on the home page -- this is PAGE_JS.)
// THE APP MENU. One button on the row, and the app list and its two controls are inside it.
//
// CLOSED BY EVERY EXIT A MENU HAS: the button again, a pick, Escape, and a pointer down anywhere else. The
// last one is a document listener and not a blur handler, because the menu holds focusable children — a blur
// fires when focus moves INTO the menu, which would shut it on the way to the thing being clicked.
var appMenuBtn = document.getElementById("appmenubtn");
var appMenu = document.getElementById("appmenu");
function appMenuOpen() {
  return !!appMenu && !appMenu.hidden;
}
// PLACED BY SCRIPT, because the menu lives at the END of the body so that document order paints it above the
// app panel with no z-index (see the markup). Out there it has no positioned ancestor, so "under the button,
// right edges aligned" is arithmetic rather than a CSS offset.
//
// RIGHT-ALIGNED and clamped to the viewport: the button is at the row's right end, so the menu opens INWARD
// and a narrow screen cannot push it off. Recomputed on every open rather than cached — the row's width
// changes with the panel, the app and the window.
function placeAppMenu() {
  if (!appMenu || !appMenuBtn || !appMenuBtn.getBoundingClientRect) return;
  var r = appMenuBtn.getBoundingClientRect();
  appMenu.style.top = (r.bottom + 4) + "px";
  // From the RIGHT, so the menu grows leftwards from the button's right edge; 8px keeps it off the very edge
  // on a phone, where the button itself sits against it.
  appMenu.style.right = Math.max(8, innerWidth - r.right) + "px";
}
function setAppMenu(on) {
  if (!appMenu || !appMenuBtn) return;
  // ONE OPEN MENU AT A TIME (card t20261021-063446-f637): this is the second of the two menus this document
  // owns, so opening it shuts the row menu -- and every menu added later -- through the one registry in
  // PANEL_JS rather than by this file knowing about them.
  if (on) shutMenu("apps");
  // PLACED BEFORE IT IS SHOWN: a menu revealed at last open's coordinates jumps, and on the first open it
  // would flash at 0,0.
  if (on) placeAppMenu();
  appMenu.hidden = !on;
  appMenuBtn.setAttribute("aria-expanded", on ? "true" : "false");
}
function closeAppMenu() {
  setAppMenu(false);
}
keepFocus(appMenuBtn);
if (appMenuBtn) {
  appMenuBtn.onclick = (e) => {
    e.preventDefault();
    setAppMenu(!appMenuOpen());
  };
}
// ESCAPE CLOSES IT and puts the caret back where it was — the composer keeps focus throughout (keepFocus),
// so there is nothing to restore, only a menu to shut. **AND IT IS A LAYER ON THE ONE ESCAPE STACK**
// (client/panel.js, beside the drawer): escLayer and the single listener that reads it belong to PANEL_JS,
// which runs before this text in the same module script, so the stack is in place by this line. Rank 80 is
// over the drawer (60) and under the rename dialog (100), which is exactly where this menu paints — it is at
// the END of the body (see the markup note above) and the dialog is appended after it. The registration is
// here because this is the file that knows there is an app menu at all: the picker and /settings inline
// PANEL_JS with no PAGE_JS, and a name they do not have must not be reached for.
escLayer("appmenu", 80, appMenuOpen, closeAppMenu);
// AND THE SAME THREE ANSWERS, IN THE REGISTRY THAT KEEPS ONE MENU OPEN (PANEL_JS menuLayer): a name, whether
// it is open, how to close it. Registered here for the reason the line above is: this is the file that knows
// there is an app menu at all.
menuLayer("apps", appMenuOpen, closeAppMenu);
// A POINTER DOWN OUTSIDE, listened for in the CAPTURE phase so it runs before a control inside the menu
// cancels the event; the containment test is what keeps a click on an app row from closing the menu
// before that row's own handler runs.
addEventListener("pointerdown", (e) => {
  if (!appMenuOpen()) return;
  // BOTH elements, because they are no longer nested: the button is in the top row and the menu is at the end
  // of the body. A pointer down on either is inside the control.
  var t = e.target;
  if (!t) return;
  if (appMenuBtn && appMenuBtn.contains && appMenuBtn.contains(t)) return;
  if (appMenu && appMenu.contains && appMenu.contains(t)) return;
  closeAppMenu();
}, true);
// AND THE ONE PLACE THAT LISTENER CANNOT SEE: the app panel is an <iframe>, so it is a SEPARATE DOCUMENT, and
// a pointer down inside it is dispatched in there and never reaches this page's window. Reported 2026-09-30:
// the menu stayed open over the app while the same click on the banner or the chat shut it.
//
// THE APP'S DOCUMENT TELLS US, and this page does not reach in. It attached a capture-phase pointerdown
// listener INSIDE the frame until 2026-10-02, through the frame's own contentDocument -- which works only while the
// frame is SAME-ORIGIN, and same-origin is exactly what an app stops being the day it is PUBLISHED: served
// by its own origin, contentDocument is null, and this page has no business listening in there anyway. The
// page loombot serves has one line spliced into it (loombot/routes.ts, appPageSnippet) which posts
// {type:"loom/panel-dismiss"} to its parent on a pointer down, so the same press arrives here as a MESSAGE.
//
// VALIDATED ON RECEIPT, ON BOTH HALVES, and neither is decoration: any window can post to this one, so the
// SOURCE must be this frame's own window and the ORIGIN must be the one the app is served from. Today that
// is this page's origin -- loombot serves the bytes -- and the day a published app is served from its own, it
// is the registration's origin instead: one comparison, in this one place, which is where that change
// belongs (tracked).
//
// A MESSAGE AND NOT pointer-events:none ON THE FRAME, which was the other candidate: that path has to
// SWALLOW the pointer down to shut the menu, so the thing the human clicked in the app would not happen.
// This cannot swallow anything even by accident -- the press happened in the app's own document and all
// that arrives here is the news of it -- so the click still reaches the app, which is the whole point of
// shutting the menu this way.
//
// STILL NOT COVERED, said rather than discovered later: a document nested INSIDE the app (the file viewer's
// PDF is one) is a third document, and a click in there is invisible to the app page's own listener too.
addEventListener("message", (e) => {
  // FROM ONE OF THE PANEL'S OWN FRAMES, checked against the pool whole rather than the shown frame alone:
  // the provenance that matters is "one of ours", and which one it was does not change what a press in an
  // app's document means.
  var fromOurs = false;
  framePool.forEach(function (r) {
    if (r.el.contentWindow && e.source === r.el.contentWindow) fromOurs = true;
  });
  if (!fromOurs) return;
  if (e.origin !== location.origin) return;
  var d = e.data;
  // **A FRAME ASKED TO BE CLOSED** (card t20261027-025619-fb7e). The app's page posts this when its Close
  // cannot go through its app — the channel is down, or the app is durable and answers `detached` — and
  // THE HALF IT CANNOT DO IS THIS PAGE'S: deregister that frame (a real unload, so its document and state
  // go) and, if it was the one on screen, fold the panel. The app KEEPS RUNNING and its TAB STAYS: the
  // strip is loombot's view of what is registered, and a click on it re-opens the app as a fresh frame,
  // which repaints from its own kept read (rule 8). One handler, every app: the page contract posts it.
  if (d && d.type === "loom/app-close") {
    var closedKey = null;
    framePool.forEach(function (r, k) {
      if (r.el.contentWindow && e.source === r.el.contentWindow) closedKey = k;
    });
    if (closedKey === null) return;
    var onScreen = closedKey === openedKey;
    if (onScreen) foldApp();
    evictFrame(closedKey);
    if (onScreen) {
      openedApp = null;
      openedKey = null;
    }
    return;
  }
  // **A FRAME ASKING FOR THE SESSION TO BE RENEWED** (card t20261027-145404-6a9e). An app page's POST comes
  // back 401 once the session cookie's absolute life has run out, and the renewal is THIS page's: the
  // device exchange is one copy (`client/device.js`, behind `platform.renew()`), and an app page cannot
  // reach it. The frame asks, this page renews, and the answer goes to the frame that asked. ONE EXCHANGE
  // FOR THE WHOLE BURST -- `platform.renew()` is already single-flight, so six frames meeting the same
  // expiry mint one session, not six.
  if (d && d.type === "loom/app-renew") {
    renewForFrame(e.source, d.id);
    return;
  }
  // **A FRAME ASKED FOR A URL TO BE OPENED** (2026-11-02). A press on an `href` inside a frame takes the
  // FRAME away instead of opening anything -- measured 2026-10-09, relative and absolute alike -- so a
  // rendered link can never be the way out of an app. A TAB is this page's act, it is top-level, and the
  // app keeps its document, its scroll and its place. The file viewer's markdown links are the first caller.
  //
  // IT USED TO BE THE ONLY WAY OUT: the frame's sandbox withheld popups, so `window.open` inside an app
  // returned null (measured 2026-09-24). That attribute is gone as of 2026-11-06 (makeFrame), so an app
  // CAN open its own tab now -- and this message stays what it always was: the path that does not cost the
  // app its document, which a browser tab always does.
  // VALIDATED LIKE EVERY OTHER MESSAGE, ON BOTH HALVES (source and origin, above), AND ITS URL IS CHECKED
  // TOO: a message that could make this page open any string would turn the panel into a gadget for
  // whatever an app's document happens to render. http(s) and mailto are what a markdown link may be and
  // what this page will open; anything else gets no tab and no answer.
  if (d && d.type === "loom/open-url") {
    openInTab(String(d.url ?? ""));
    return;
  }
  if (!d || d.type !== "loom/panel-dismiss") return;
  // AND IT SHUTS WHICHEVER MENU IS OPEN, not only this one (card t20261021-063446-f637). The press landed in
  // the app's own document, so no click of ours ever fires -- a menu over the panel stayed open on the one
  // gesture a person makes to get rid of it, and the row menu was the one that did. shutMenu is the registry
  // in PANEL_JS: this message is the ONLY path from a press inside a frame to a menu in this document, and
  // there is deliberately no second one.
  shutMenu();
});
/**
 * OPEN A URL IN A TAB OF THE REAL BROWSER, which is the one destination a frame cannot reach itself.
 *
 * `noopener` is not decoration: without it the opened page gets `window.opener` and can navigate THIS page
 * (its `Referer` too), which would hand a stranger's site the session the app panel is standing in.
 * `noreferrer` is not asked for separately because `noopener` already implies it in every browser this
 * ships to, and `open()`'s feature list cannot name it on its own.
 *
 * THE SCHEME LIST IS THE RENDERER'S (`loom/library/file-viewer/render.ts` `safeUrl`): a markdown link may be
 * http, https or mailto, and a `javascript:` one never reaches here at all. It is spelled here as well
 * because THIS is the code that acts — a guard that lives only in the caller is a guard the next caller
 * does not have.
 */
function openInTab(url) {
  var u = String(url || "").trim();
  if (!/^(?:https?|mailto):/i.test(u)) return;
  try {
    globalThis.open(u, "_blank", "noopener");
  } catch {
    /* a browser that refuses a tab has refused it; nothing here can open one another way */
  }
}
/**
 * RENEW THIS PAGE'S SESSION FOR A FRAME THAT HAS JUST BEEN REFUSED, and tell it what happened.
 *
 * NOTHING NAVIGATES HERE. The panel's own read answers a 401 with `authedFetch`, which LEAVES for the door
 * when the renewal fails (`it cannot get the session back`) — right for a read this page needs, wrong for a
 * frame's request: navigating away would take the whole panel, and the app with it, out from under a person
 * because one press was refused. So a failed renewal is a FALSE ANSWER and the frame says its own sentence.
 */
async function renewForFrame(win, id) {
  if (!win) return;
  var ok = false;
  try {
    var back = await platform.renew();
    ok = !!(back && back.ok);
  } catch { /* no renewal, and the frame is told so */ }
  try {
    win.postMessage({ type: "loom/app-renewed", id: id, ok: ok }, location.origin);
  } catch { /* a frame that went away is nobody to answer */ }
}
// AND THE PLACEMENT FOLLOWS THE BUTTON while it is open: a resize (or a phone rotating) moves the row's right
// edge, and a menu left at the old coordinates would sit away from its own button.
addEventListener("resize", () => {
  if (appMenuOpen()) placeAppMenu();
});
// HIDE (#appclose, labelled "Hide the panel"): the app goes off screen, and it is the only control that does
// (picking an app never hides). foldApp, so the frame stays loaded, the app keeps running and stays
// connected, and picking it again brings it back at once. It said "Close the app" with a multiplication sign
// until 2026-09-29, which described something it never did. It is a menu item since 2026-09-30.
var appClose = document.getElementById("appclose");
keepFocus(appClose);
if (appClose) {
  appClose.onclick = () => {
    // The menu goes with it: leaving it open over a panel that just left would be a menu about nothing.
    closeAppMenu();
    foldApp();
  };
}
// **THE WELCOME IS THE PICKER'S, AND IT IS ALWAYS THERE** (Xiaohu, 2026-10-22: "Clicking new session should
// go to the home page, and it should show the welcome message whether or not there are other sessions").
// The markup is in the document (`shared/web_page_html.ts` #welcome, shipped with `hidden`), because the edge
// serves ONE file at `/`, `/client/` and `/session/<id>` and so cannot decide a greeting per request: what says a
// document is a picker is the PATH, and HERE is that path read once (PANEL_JS).
//
// ONE ASSIGNMENT, AND NOTHING ABOUT THE SESSION LIST IN IT. Reading the rows here -- "show it when there are
// none" -- is the one thing that would turn the greeting into an empty state, which is exactly what it is not:
// it is the page, and the list is the sidebar. `tests/loombot_routes_test.ts` asserts it at zero rows and at
// twenty for that reason, and `tests/web_conversation_test.ts` asserts this line both ways.
var welcomeEl = document.getElementById("welcome");
if (welcomeEl) welcomeEl.hidden = HERE !== "new";

// The rows the server put in this page, on screen before the first fetch is even sent.
panelFirstPaint(HERE);
// THE SNAPSHOT AT LOAD, and it is the page's own: the server inlined the rows it had, and these two reads
// are what make the page agree with the server as it stands. They are ALSO the answer to "what does a page
// that missed a nudge do" — every way this page can come back to life re-reads both lists by hand (a socket
// that opens, a tab that becomes visible again), and none of them is a clock.
refreshPanel(HERE);
refreshTabs();
// **THE 3-SECOND POLL IS GONE FROM THIS PAGE** (2026-10-19, card t20261019-213042-a6d0).
//
// WHAT IT COST, and it is the whole Cloudflare bill rather than a front-end nicety. The object hibernates
// perfectly when nothing asks it anything (a measured day with a live device socket: 24.1 h of socket life,
// 17 requests, 0.7 s billed awake, 0.1 GB-s), while a tab left open measured 1,016 requests, 2,932.7 s awake
// and 375.4 GB-s in 49 minutes — about **1,200 requests and 460 GB-s PER OPEN HOUR**, and 24 h of it is 85%
// of the daily free duration (`loom-hq/apps/loom-relay/COST-2026-10-19.md` §2d). GB-s is the object's MEMORY
// times the seconds it is AWAKE and not bandwidth, so what is being paid for is THE WAKING: a slower poll
// would still wake it, and moving fewer bytes would save nothing. On the relay both of these reads ride the
// tunnel (`client/platform.relay.js` `send` -> `client.call`), i.e. they are frames the Durable Object has to
// forward, which is why the fix has to be "ask less often" and not "ask for less".
//
// NOTHING HAD TO BE BUILT TO CARRY THE REPLACEMENT: **this page already holds a socket**, and the server has
// been able to nudge a page on it since the client channel was written: loombot says `{"event":"sessions"}` when
// the session list moves and `{"event":"apps"}` when this session's app strip moves, to any page socket that
// has ASKED to be told (`loombot/routes.ts` `pushClients`, and the `watch` frame this page sends as its socket
// opens, below). When nothing changes NOTHING crosses the tunnel, and the object hibernates exactly as it does
// with no page open at all.
//
// THE THREE GUARDS THE TIMER'S CALL SAT BEHIND ARE NOT GONE, and this is why an event-driven redraw needs no
// flag of its own: `refreshPanel` returns early while a rename or a model dialog is open (the list must not be
// rebuilt under a field somebody is typing in) or while a renewal is in flight, and EVERY path that closes
// those dialogs calls it again (`client/panel.js`). A nudge that arrives during one is dropped exactly as a
// tick was, and the catch-up is the dialog's own close. A read that fails still leaves the last good list on
// screen, as it did.
//
// KEPT AS A CALL AND NOT DELETED: the panel module stops a page's own timer on the way to the door
// (`leaveForDoor`), and a page with no timer says so here rather than leaving a handle behind.
setPanelTimer(null);
// **AND THE ONE THING A CLOCK BUYS THAT NO EVENT CAN: THE PAGE THAT WAS ASLEEP.** A tab the browser froze (a
// phone in a pocket, a laptop with the lid shut) can have missed a nudge nobody was able to deliver, and
// coming back to it is exactly the moment somebody is about to read the list. This is Xiaohu's own suggestion
// — refresh when the reader looks — taken in the form that costs nothing while nobody is looking: no clock,
// no request, and one pair of reads at the moment the tab becomes visible or the window takes focus.
function refreshNow() {
  if (document.visibilityState !== "visible") return;
  refreshPanel(HERE);
  refreshTabs();
}
addEventListener("visibilitychange", refreshNow);
addEventListener("focus", refreshNow);
// inp, log and bar are looked up in PANEL_JS, which both pages inline: one handle per element, and this page
// (the only one with a renderer to feed) reads them from there.
const status = document.getElementById("status");
// THE ROW IS ONE COMPONENT (2026-12-18): it owns the word and the card, and a caller cannot take one away by
// assigning `textContent`. `client/status_row.js` carries the argument.
const statusRow = createStatusRow(status, document.getElementById("statuscard"));
// THE ROW'S EXPLANATION IS AN ELEMENT, not a `title` attribute (2026-12-18): iOS does not show one, and the
// agent card beside it has been an element since 2026-09-30.
const statusCard = document.getElementById("statuscard");
const ctxEl = document.getElementById("ctx");
const agentsEl = document.getElementById("agents");
const agentCount = document.getElementById("agentcount");
const agentCard = document.getElementById("agentcard");
// Escape closes the card for a keyboard user, who opened it by focusing the count: blur is what closes it.
// **NOT A LAYER ON THE STACK, AND GUARDED BY IT** (client/panel.js): this takes no layer down — it gives up
// the caret, and the key is here at all only because the CARD is what the keyboard was on. So it asks the
// stack first: with a layer open the press belongs to that layer, and one press still has one effect. (The
// card itself paints under everything: it is drawn from #agents by SHELL_CSS, in the page, not over it.)
agentsEl.onkeydown = (e) => {
  if (e.key !== "Escape" && e.key !== "Esc") return;
  if (escTop()) return;
  agentsEl.blur();
};
let cardSig = "";
// One place the socket is built, because reconnecting has to wire the SAME handlers — a reconnect that
// forgot onmessage would leave a page that is connected and never updates, which is worse than dead.
function openSocket() {
  // THE ADDRESS OF THE SOCKET IS THE ADDRESS OF THE DOCUMENT (panel.js `socketBase`): a conversation's is under
  // its own mount, and the PANEL's is the panel's own - which is what a settings address is, whatever path it
  // was reached by. `contentBase()` alone asked `/settings/ws` for a socket, which nothing answers.
  const s = platform.openConversationSocket(socketBase() + "/ws");
  // EVERY HANDLER SPEAKS ONLY FOR THE SOCKET THE PAGE HOLDS: showing another session (or a retry)
  // closes one exchange and opens another, and the one on its way out must not retry into a duplicate
  // connection or draw a frame after the reader has moved on.
  s.onmessage = (ev) => {
    if (s === ws) onFrame(ev);
  };
  s.onclose = (e) => {
    if (s === ws) onClose(e);
  };
  s.onopen = () => {
    if (s === ws) onOpen();
  };
  return s;
}
let ws = openSocket();
/** THE ONE RETRY THIS PAGE HAS IN FLIGHT, so two of them cannot build two sockets (see `replaceSocket`). */
let retryTimer = null;
/**
 * ============ THE ONE WAY THE PAGE SWAPS THE EXCHANGE IT HOLDS (card t20261101-013054-4075) ============
 *
 * BUILD THE REPLACEMENT FIRST, THEN LET GO OF THE OLD ONE. Two callers, and they are the same act: a socket that
 * closed on its own (`retry` below) and a socket whose CONNECTION was replaced under it (the subscription under
 * this function). Both have to go through `openSocket`, because a socket built anywhere else has no handlers -
 * a page that is connected and never updates, which is worse than dead (the note on `openSocket` above).
 *
 * THE OLD ONE IS CLOSED, and not merely forgotten: the relay gives a device THREE client sockets and closes the
 * fourth tab (`relay/protocol.ts` `MAX_CLIENT_SOCKETS_PER_DEVICE`), so an abandoned exchange that nobody closed
 * is this tab spending another tab's socket. Its handlers are already guarded (`s === ws`), so the close it
 * may answer with is a no-op.
 *
 * THE PENDING RETRY IS CANCELLED, which is what makes ONE rebuild one rebuild: a socket that closed and whose
 * retry is in flight, and a link that comes up, are two reasons to build and only ever one socket.
 */
function replaceSocket() {
  if (retryTimer !== null) {
    clearTimeout(retryTimer);
    retryTimer = null;
  }
  const old = ws;
  ws = openSocket();
  // **A SWAPPED SOCKET IS NOT THE SESSION ENDING, SO THE FRAME IN FLIGHT IS PUT BACK** (2026-11-07). The close
  // this swap causes is DELIVERED TO NOBODY: `openSocket` guards every handler with `s === ws`, so by the time
  // the old socket answers it is no longer `ws` -- and `onClose`, the one place that re-sends a frame that has
  // left (`putTheFrameBack`), therefore never runs. That is right for what a close MEANS and wrong for what it
  // costs: a send written to the old exchange just before the link died was never asked about again, its ack
  // was never coming (the machine answers the socket the frame ARRIVED on), and the press's ceiling said "no
  // answer from the machine" fifteen seconds later about a message that had in fact landed.
  //
  // PUT BACK ON THE NEW EXCHANGE, not the old one: the socket just built is still CONNECTING, so the frame goes
  // into `pending` and `onOpen` carries it, under the id it already has -- which `loombot`'s `alreadySent` makes
  // a repeat answered again and delivered once. It is a no-op for a frame that never left, so an ordinary
  // reconnect still queues exactly one copy.
  putTheFrameBack(sending);
  try {
    if (old) old.close();
  } catch { /* already closed, or never opened */ }
  return ws;
}
// ============ THE EXCHANGE IS A SUBSCRIBER TO THE LINK COMING UP, AND NOT A STEP IN ANY PATH ============
//
// THIS IS THE WHOLE FIX, AND IT IS ONE REGISTRATION (card t20261101-013054-4075). A page has two ways of having a
// link put under it: a LOAD, which builds this socket, and a RECONNECT - `repairTheLink`, `resumeOnVisible`, a
// redial, a returning tab - which puts a new connection under the same page and constructs nothing. So a socket
// that was built by the load and whose connection then went away was riding a link that no longer existed, and
// NOTHING LOOKED: measured 2026-10-31 as 'transport ready, send parks, status connecting', where a reload was the
// only way back. The fix is deliberately NOT `replaceSocket()` added inside the repair: the repair is one path,
// the next path that brings a link up would miss it, and that is exactly the shape of the bug. The link coming up
// is announced by the platform (`client/platform.relay.js` `onLinkUp`), from the one place that already decides a
// connection has joined, and this subscription hears every one of them - including the paths that do not exist
// yet. A caller cannot forget what it does not have to remember.
//
// ============ THE RIDE IS THE FACT, AND `readyState` IS NOT IT (2026-11-07, MEASURED) ============
//
// WHAT IT ASKS IS ONE QUESTION, and it is the platform's to answer: is the socket this page holds riding the
// connection that just came up? If yes, this is the first link-up of a page's life (or one socket already
// rebuilt), and there is nothing to do - ONE REBUILD PER LINK-UP, asserted in `tests/client_resume_redial_test.ts`
// and made to go red by dropping the guard. If no, the exchange is rebuilt onto the connection that is up.
//
// THIS HELD A SECOND CLAUSE FOR ONE EVENING - `if (ws.readyState === WebSocket.OPEN) return;` - on the reading
// that an OPEN socket can still carry a frame. THE OWNER'S OWN MEASUREMENT KILLED IT: `现在我每次发消息 relay 都
// 重连`, every send reconnected the relay. That is the same fact from the other side. On the relay home the
// conversation socket is a tunnel exchange (`client/platform.relay.js` `openConversationSocket`), and its
// `readyState` is the peer's own state (`relay/peer_ws.ts`) which stays OPEN until the stream ends and
// `finish(1006)` runs - so through the WHOLE window in which its ride is gone it still says OPEN.
// `carriedOn()` against `linkGen` (`client/platform.relay.js` 3078) is the only fact this page has about
// whether an exchange is still on a live connection, and it is exactly the fact `readyState` cannot supply.
//
// SO THE ZOMBIE A SUSPENDED PHONE LEAVES - an exchange the platform has abandoned, which NOBODY WILL EVER
// CLOSE - would be KEPT. Every frame written into it goes nowhere (`relay/peer_http.ts` refuses a request on a
// link that is not handshaken), no ack can come back, and the send's own 4 s deadline then concludes the link
// is dead and re-dials the relay: `sendTimedOut` -> `retryTheSend` -> `relinkNow` -> `redialNow` -> a new
// connection -> `linkGen += 1` -> this event again. ONE SEND, ONE RELAY RECONNECT, for ever.
//
// The test that pins it is `tests/client_conversation_rebuild_test.ts` "a socket whose ride is gone is REPLACED
// even though it still says OPEN", and its mutant is that clause.
platform.onLinkUp(function () {
  if (platform.ridingLiveLink(ws)) return;
  replaceSocket();
});
// ============ A PAGE THAT HAS SAID WHY IT HAS NO LINK DOES NOT GO ON CLAIMING IT IS CONNECTING ============
//
// `#status` is the one line that says what this page is DOING, and it has always been this socket's to write:
// it says `connecting…` until the session socket opens and the machine's own word arrives. WHICH MADE IT A LIE
// ON THE ONE PATH THAT MATTERS (card t20261028-195314-6256): with no machine at the relay, the page can say so
// in the composer's line - and `#status` went on reading `connecting…` for as long as the reader watched,
// which is why an observer called a page that had just explained itself a hang (measured: 28 seconds on the
// gate that accepted the relay's no-device close). So the word is asked for rather than assumed: the platform
// answers `""` until the page has concluded something, and `not connected` once a sentence is on screen and
// the link behind it was stopped (`client/platform.relay.js` `linkSaid`).
/**
 * THE WORD, AND THE HOVER THAT SAYS WHICH STUCK PAGE THIS IS (Xiaohu, 2026-12-14). The word alone cannot tell a
 * page that never redialled from one that spent its budget and gave up; the `title` can, and it is the same place
 * this page already puts a detail that must not take a row's room (`drawAgents`).
 */
function sayLink() {
  statusRow.set({ word: platform.linkSaid() || "connecting…" });
  // ONLY WHILE THERE IS SOMETHING TO EXPLAIN: a `ready` page has no question to answer, and a tooltip on it
  // would be a promise that hovering tells you something.
  // ALWAYS, AND NOT ONLY WHEN THE LINK HAS A SENTENCE: `connecting…` is the state a person waits in, so it is the
  // one that owes an explanation. `linkDetail()` says `last no sentence yet` on a ready page, which is true and
  // harmless - and on a page that is stuck it says how many asks, redials and probes have happened.
  linkTitle = platform.linkDetail();
  applyStatusTitle();
}

/**
 * **THE ROW HAS ONE HOVER AND TWO THINGS THAT WANT TO PUT SOMETHING IN IT** (measured 2026-12-17, from a phone:
 * `connecting…` with no tooltip at all). This file wrote `#status.title` in two places - `sayLink`, for the link's
 * own counts, and `drawStatusRow`, for a stalled agent's sentence - and `drawStatusRow` runs on EVERY frame, so a
 * frame with nothing stalled set the title to `""` and erased the link's text within the same tick. The hover was
 * never visible, on any page, and nothing failed: `title` is not something a test reads unless it is asked to.
 *
 * THE ORDER IS THE ANSWER'S: a stalled agent is what the person has to act on, so its sentence wins; the link's
 * counts are what explains a row that is merely stuck, and they are the only thing there when nothing is stalled.
 */
let linkTitle = "";
let stalledTitle = "";
function applyStatusTitle() {
  // THE COMPONENT OWNS THE CARD, the hint that says there is one, and the attribute a desktop may still show.
  statusRow.set({ detail: stalledTitle || linkTitle });
}
sayLink();
/**
 * AND IT ASKS AGAIN WHENEVER THE PAGE'S OWN ANSWER CHANGES (Xiaohu, 2026-10-29).
 *
 * Three of the four facts that decide this word are not events on THIS socket: the page saying its sentence, the
 * page GIVING UP after its budget of asks (`client/platform.relay.js` `ABSENT_GIVE_UP_ASKS`), and a person
 * pressing retry. The moment that matters is the third - a page that stopped asking at about a minute and fifty
 * seconds has no socket of its own left to report anything, so without this subscription the word would sit on
 * `connecting…` over a page that had already stopped: exactly the lie this status line was changed to stop
 * telling, arriving from the other side.
 *
 * IT ASKS THE SAME QUESTION AND WRITES THE SAME STRING as the three sites around it, on purpose: one word, from
 * one place (`platform.linkSaid`), so a failure and a recovery cannot spell it differently. `onSaid` is the
 * PERMANENT channel (a page that has been working for hours must hear the fourth answer), and the local client
 * answers `linkSaid` with `""` and `onSaid` with nothing at all, which is the right answer for a page that
 * never has this state.
 */
platform.onSaid(function () {
  sayLink();
});
// atBottom, and the scroll listener that keeps it current, are in PANEL_JS beside the composer whose height
// they are about: the picker box grows into the same room, so the question is not the conversation own.
// THE SCROLL CONTAINER IS #log AND NOT THE DOCUMENT (card t20261028-043441-1e6c): readerScrollTo moves the
// transcript, in whatever document or frame this page is served from, and nothing here scrolls a window.

/**
 * A PICTURE THAT IS NOT THERE, said in words.
 *
 * Two ways a page learns it: the frame's block carried no key (the machine could not snapshot the bytes,
 * and said why), or the key's URL answered 404 — a session folder replaced, a run directory swept, and
 * the snapshot with it. Before a picture's bytes were carried BY REFERENCE it could not be missing, so
 * this sentence had no reason to exist; now it is the difference between a reader who knows why the
 * picture is gone and one who sees a broken-image icon and guesses.
 *
 * A `.para`, because that is the block every other literal lane draws and it already has the margins.
 * No new class: the stylesheet is not this card's to change.
 */

// ONE item, built from its payload and nothing else. Lifted out of the message handler unchanged so
// that the only new thing below is WHEN it is called.
function renderItem(it) {
  // CONTROL CHARACTERS AND ANSI SEQUENCES ARE NOT TEXT, and this is where they stop.
  //
  // A subprocess writes colour codes into its output (deno test is the everyday one, and any tool that
  // colours its own errors is another). A TERMINAL interprets them; a browser has no terminal to interpret them
  // with, so the page showed the raw ESC byte as a box glyph followed by its parameters -- reported by Xiaohu on
  // 2026-10-02 from a screenshot of a tool result, which is the only reason this is here and not "obvious".
  //
  // STRIPPED AT THE RENDERER, not at capture: the value the AGENT read is untouched (the transcript and the log
  // file still hold byte-for-byte what the command printed), and the surface that had nothing to show for it is
  // fixed. It is also the safer default -- in a real terminal a control sequence can move a cursor and rewrite a
  // line, which is a way to make output look like it never failed -- so nothing a process printed should reach a
  // renderer unfiltered.
  function stripControls(s) {
    return String(s)
      .replace(/\u001b\[[0-9;?]*[A-Za-z]/g, "") // CSI: colour, and every cursor move
      .replace(/\u001b.]/g, "") // OSC: window title and friends
      .replace(/\u001b./g, "") // any other two-byte escape
      .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ""); // the rest of C0, but NOT newline and tab
  }
  const div = document.createElement("div");
  div.className = "item " + it.kind;
  // A HARNESS notice gets its own class, so the CSS can mark it as loom speaking. The page's own greeting
  // is a notice too and carries no flag, which is the distinction the field exists for (web_items.ts).
  if (it.harness) div.className += " harness";
  // The BAND is the outer div and the content goes in a centred inner column, so a background reaches the
  // window edge while the text stays aligned with the input row.
  const inner = document.createElement("div");
  inner.className = "inner";
  div.appendChild(inner);
  // AN IMAGE CANNOT CARRY THE TURN MARKER: '» ' and '···  ' are ':first-child::before' rules, and an <img> is
  // a replaced element, which draws no ::before. So an item that OPENS with a picture (a paste with no words)
  // gets an empty '.para' ahead of it for the marker to hang on. The agent lane has no marker to keep.
  if (
    (it.kind === "you" || it.kind === "machine") && it.blocks.length &&
    it.blocks[0].kind === "image"
  ) {
    const mark = document.createElement("div");
    mark.className = "para";
    inner.appendChild(mark);
  }
  for (const b of it.blocks) {
    // NOTHING A PROCESS PRINTED REACHES THE RENDERER UNFILTERED (why: stripControls). Both the literal path
    // and the markdown one read b.text, so this is the single place it has to happen.
    if (typeof b.text === "string") b.text = stripControls(b.text);
    if (b.kind === "image") {
      // A PICTURE IS FETCHED, NEVER CARRIED (2026-10-23, card t20261023-035736-5d77). A block holds the
      // snapshot's content-hash NAME and the bytes come from `/shown/<key>` — the address a reply's
      // picture already uses, served `max-age=31536000, immutable` — so a picture is fetched ONCE and
      // then comes out of the browser's cache, and no frame after the first carries it again. It used to
      // be a data URL in the block itself, which every frame of every turn re-sent.
      //
      // A BLOCK THAT CANNOT NAME ONE IS SAID, NOT DRAWN: the machine can be missing the bytes (a swept
      // run, a replaced session folder) in a way an inlined picture never could.
      // A BLOCK THAT NAMES NO PICTURE IS DRAWN AS NOTHING. It used to say a sentence, and Xiaohu's rule
      // (2026-10-24) is that an absent picture needs no prose: the item's own text still reads, and a sentence
      // describing what is not there is a cost every reader pays for a case that is rare.
      if (!b.key) continue;
      const img = document.createElement("img");
      // THE BLANK GOES IN FIRST, so no browser request is made for the unmapped path — the same rule
      // markdown.js follows, and the reason it matters: through the relay the address is resolved before
      // it exists, and a browser that asked early would ask the edge for a picture it does not have.
      img.src = BLANK_PIXEL;
      shownUrl(b.key).then(function (u) {
        img.src = u;
      });
      // AND IF THE BYTES ARE GONE ANYWAY, SAY IT. `readSnapshot` answers 404 for a key it cannot read, and
      // that 404 is the one thing this change makes possible: the bytes used to BE the frame. A broken
      // image icon with no explanation is what this replaces.
      // THE PARENT IS ASKED FOR, NOT ASSUMED (2026-10-24, card t20261023-235935-762c). This used to call
      // `inner.replaceChild`, which THROWS when the <img> is not a direct child - a tool-result picture is
      // wrapped in its thumbnail - and the `catch` below then swallowed the throw, so the sentence this handler
      // exists to draw never appeared and the picture stayed a broken glyph. The one case that matters is the
      // node still being in the document, so that is what is checked.
      // A PICTURE THAT FAILED IS THE BROWSER'S OWN GLYPH, AND THAT IS THE DECISION (Xiaohu, 2026-10-24): an
      // empty box with a question mark says "there was a picture here" well enough, and a sentence for it is text
      // that every reader pays for so that a rare case can be spelled out.
      // A TOOL-RESULT image FOLDS to a thumbnail and expands on click (Xiaohu, 2026-09-25): it is what the
      // agent saw, kept for the audit trail, but a debugging turn with ten screenshots must not drown the
      // one picture meant for the human -- which is drawn full size from the reply. Size says who it is for.
      // **AND ITS HEIGHT IS THE TRANSCRIPT'S WHENEVER IT LANDS** (card t20261104-174810-7101). The rows are
      // laid out and stuck to the edge BEFORE the bytes arrive - the block carries a key and the picture is
      // fetched afterwards (this branch's first comment) - so a session whose arriving rows are shorter than
      // the picture that follows them would otherwise leave a reader at the edge looking at the middle of it.
      // The same one stick, and it refuses a reader who is up in this document (panel.js readerStick).
      img.onload = function () {
        readerStick();
      };
      if (it.kind === "machine") {
        img.className = "thumb";
        img.title = "click to expand";
        img.onclick = function () {
          const open = img.className === "thumb open";
          img.className = open ? "thumb" : "thumb open";
          img.title = open ? "click to expand" : "click to fold";
        };
      }
      inner.appendChild(img);
    } else if (it.kind === "agent") {
      // MARKDOWN IS THE AGENT'S REPLY ONLY (Xiaohu, 2026-09-23). Fenced code becomes a highlighted <pre>,
      // a table a real table, and prose stays a text node under the same pre-wrap rule as before.
      var parts = textNodes(b.text, it.shown);
      for (var q = 0; q < parts.length; q++) inner.appendChild(parts[q]);
    } else {
      // EVERY OTHER KIND IS LITERAL: tool calls and results ('machine'), notifications ('notice') and your
      // own words ('you'). Markdown there was never asked for — a tool result full of pipes or stars is data,
      // not prose, and parsing it hid what was actually said.
      //
      // Wrapped in the same '.para' block the markdown path produces, NOT appended as a bare text node: the
      // turn markers are element rules ('.you .inner > :first-child::before' is "» ", '.machine ...' is
      // "···  "), and CSS structural pseudo-classes do not count text nodes — a bare text node has no
      // ::before, so both markers would have silently disappeared. Same margins as before for the same
      // reason. pre-wrap on '.item' keeps the newlines and wraps the long lines.
      var plain = document.createElement("div");
      plain.className = "para";
      plain.appendChild(document.createTextNode(b.text));
      inner.appendChild(plain);
    }
  }
  if (it.kind === "machine" && it.count > 1) {
    const n = document.createElement("span");
    n.textContent = " (" + it.count + " steps)";
    inner.appendChild(n);
  }
  // The newest result's METADATA (elapsed, budget, ...) -- its own small row, never part of the value, which
  // is why it is a field on the item and not text in a block (loom/providers/tool_meta.ts).
  if (it.kind === "machine" && it.meta) {
    const md = document.createElement("div");
    md.className = "meta";
    md.textContent = it.meta;
    inner.appendChild(md);
  }
  // Delegation, in one line and the same muted style. Enough to see that work was handed off and came
  // back; not a nested transcript, because a reader watching a task does not need loom's internals.
  if (it.delegated && it.delegated.length) {
    const d = document.createElement("div");
    d.className = "deleg";
    d.textContent = "delegated to " + it.delegated.join(", ") + " — reported back";
    inner.appendChild(d);
  }
  // WHEN a harness notice arrived, under its text. The bug this answers spanned an evening and a restart,
  // so "which turn was this" is the first question a reader has; a bare line of text cannot answer it.
  // Local time because the reader's clock is the browser's, and the server never guesses a zone.
  if (it.harness && it.at) {
    const when = document.createElement("div");
    when.className = "noticewhen";
    when.textContent = stamp(it.at);
    inner.appendChild(when);
  }
  // SENT, NOT YET READ. The dimmed colour (.item.queued) is the whole mark: a line of text under every
  // queued message said what the colour already says (Xiaohu, 2026-09-27). The words stay in the tooltip, for
  // anyone who wonders why a message is dim, and nothing is added to the message's own text.
  if (it.queued) {
    div.className += " queued";
    div.title = "queued — read at the agent's next turn";
  }
  return div;
}
// The serialised item that produced the node now at each index. A render cache and deliberately
// nothing more: it is only ever compared, never read back as content.
const sigs = [];
/**
 * THE TRANSCRIPT AS THE LAST STATE FRAME DREW IT -- THE ITEMS, not their signatures. The send path needs the
 * WORDS (`giveUpOnSend`), and a signature is a JSON string of an item rather than something to read them out
 * of. Written in the one place that draws them, and read by nothing that draws.
 */
var shownNow = [];
// **A STATE FRAME CAN ARRIVE DEFLATED, AND ONLY EVER BECAUSE THIS PAGE SAID IT COULD READ ONE** (2026-10-24,
// card `f41b`). The machine sends JSON to every peer that did not say so, which is what lets this page and a
// loombot a generation behind it meet: the announcement is the hello this page already sends on every open
// (`watch`, `onOpen`), and an old machine reads that frame for the one word it knows and ignores the rest.
//
// The decode is a THIRD shape of the same frame, not a second path: a binary message used to mean only the app
// carriage, and now it also means "this state frame is gzipped".
const CAN_INFLATE = typeof DecompressionStream === "function";
// DECODED IN ORDER, ONE AT A TIME. Inflating two frames concurrently lets the later one finish first, and a page
// that draws an older state last shows the wrong conversation until something else changes - the one failure a
// full-state frame cannot recover from on its own.
let inflating = Promise.resolve();
function onFrame(ev) {
  const data = ev.data;
  if (typeof data === "string") {
    frameText(data);
    return;
  }
  inflating = inflating.then(() =>
    inflateFrame(data).then((text) => {
      try {
        frameText(text);
      } catch (e) {
        failedFrame(e);
      }
    })
  ).catch(failedFrame);
}

/**
 * WHAT A BINARY FRAME SAYS, as text: gzip in, JSON out (`loombot/compress.ts` `gzipText`).
 *
 * A Blob, an ArrayBuffer and a typed array are all possible and which one arrives is not this page's decision:
 * the browser's own WebSocket hands over a Blob by default, and so does the relay's page socket
 * (`relay/peer_ws.ts`) unless it was told otherwise. One `Blob` covers all three, and its stream is what the
 * decoder wants anyway.
 */
async function inflateFrame(data) {
  const bytes = data instanceof Blob ? data : new Blob([data]);
  return await new Response(bytes.stream().pipeThrough(new DecompressionStream("gzip"))).text();
}

/**
 * A FRAME THIS PAGE COULD NOT READ IS SAID OUT LOUD, and this is the half of the card that is not about bytes:
 * a corrupt payload used to be a page showing the previous state in silence, which reads exactly like a machine
 * with nothing to say. The sentence goes where every other thing this page has to tell a person goes.
 *
 * It does NOT close the socket: the next frame is a whole state of its own, so one unreadable frame is one
 * frame late rather than a dead page.
 */
function failedFrame(e) {
  say("could not read a frame from the machine: " + (e && e.message ? e.message : e));
}

function frameText(data) {
  const msg = JSON.parse(data);
  // **A SESSION'S STATE, AS THE MACHINE SAYS IT** (card t20261104-060017-0253). One control frame per
  // transition — `{"peer":"state","session":…,"state":"idle|parked|busy","since":<ms>}` — and the ONLY place a
  // status comes from now: `loombot/routes.ts` no longer puts a word in a row or in a conversation frame, so that
  // a status flip stops re-sending either. The panel learns it here and draws one dot; this page, when the
  // session is the one it is showing, redraws its own status line and its Interrupt item from the same bytes.
  //
  // IT IS ALSO WHAT THE RELAY FORWARDS TO A PAGE IT REACHED FIRST, which is why a relayed page receives it on a
  // socket loombot never writes to: the frame is the relay's to deliver there, and the two are the same bytes.
  if (msg.peer === "state") {
    panelApplyState(msg);
    if (msg.session !== HERE) return;
    // THE WORD A CONNECT IS ANSWERED WITH (card t20261107-033909-4884). The machine sends this session's
    // state as a SNAPSHOT when the socket opens and when the page asks (`loombot/routes.ts` `stateSnapshot`),
    // because a transition is only ever sent on a CHANGE - so a page that arrived after the change would
    // otherwise wait for one that may never come. The word is therefore drawn here even when NO
    // conversation frame has landed yet: `lastStatusMsg` is null until one does, and waiting for it is
    // exactly the empty row this card is about.
    if (lastStatusMsg !== null) drawStatusRow(lastStatusMsg);
    else drawWord();
    return;
  }
  // ANY OTHER `peer` FRAME IS ANOTHER PARTY'S CONTROL (`joined`, the relay's acknowledgement of a join) and
  // nothing on this page draws it.
  if (msg.peer) return;
  // **THE SERVER'S NUDGES, AND THEY ARE READ BEFORE ANYTHING ELSE** (2026-10-19, card t20261019-213042-a6d0).
  // An event carries nothing but its name, so what arrives here is "something changed, look": the list it
  // names is re-read from the server WHOLE, and nothing is ever patched out of a frame. An event this page
  // does not know — a page left open across a deploy that adds one, or `provider`, which nothing here draws —
  // falls past these two and is ignored.
  //
  // A page that is NOT on a session gets only the first of them: the client socket has no strip behind it
  // (`loombot/routes.ts` `pushClients` says why), so `apps` never arrives and nothing here has to ask whether
  // this page has one.
  // **A `sessions` FRAME CARRIES ITS ROWS NOW, AND THAT IS THE WHOLE COST ARGUMENT** (2026-10-22, card
  // t20261022-t20261023-031657-add6). This used to be `refreshPanel(HERE)` for every nudge — a read of the
  // WHOLE list, a round trip through the relay on a relayed machine, and a rebuild of every row — to learn
  // that one agent had gone from running to idle. The frame now carries the rows that moved (each with the
  // `rev` that says which account is newer) and the ids that are gone, and `panelApplyFrame` applies them
  // through the same `applyRow` a snapshot goes through.
  //
  // AND IT ALWAYS CARRIES THEM (2026-10-30). This used to answer a frame with NO rows by re-reading the whole
  // list, because a machine older than the page sent the bare name - and the page is served by the machine, so
  // the only way to meet one older than it was to have not restarted either. `loombot/routes.ts` `pushClients`
  // is the only sender and its frame always has `rows` (and `gone` when something left), so a frame with
  // neither is not a state this page can be in. `panelApplyFrame` treats a missing list as empty, which is
  // what an older machine's bare name now is: nothing to apply, and no read.
  if (msg.event === "sessions") {
    panelApplyFrame(msg.rows, msg.gone);
    // AND THE ROW ABOVE THE COMPOSER READS IT TOO (card t20261107-033909-4884): this frame is what says a
    // session stopped or started again, and the word is the half of that a person reads. Without this line
    // the panel learned `closed` and the row went on showing the state of a moment that had passed.
    drawWord();
    return;
  }
  if (msg.event === "apps") {
    refreshTabs();
    return;
  }
  // **THE APP IN THE FRAME HAS SOMETHING TO SAY, AND THIS PAGE IS THE ONLY ONE THAT CAN CARRY IT**
  // (card t20261024-022904-fb60). An app is FETCH-FIRST: its data is one `fetch` to
  // `/session/<session>/app/<name>/__event`, carried by the service worker at the edge and by nothing special on
  // the machine, so an app has no socket of its own to be pushed down. What the app's server sends instead
  // arrives HERE, on the session socket this page already holds, as the app's name and nothing else -- and
  // the frame is told to RE-READ.
  //
  // ONE MESSAGE, NO PROTOCOL, NO FRAMING: `{type:"loom/app-changed"}` carries no data, no id and no app
  // name, because the frame knows what it is showing and there is exactly one app in it. The app answers by
  // asking again, which is the same call it makes when a person presses Refresh -- one code path, not two.
  //
  // AND IT GOES TO THE FRAMES THAT EXIST: `openedApp` no longer gates this -- the pool holds a document
  // per open app, shown or hidden, and a notice about an app nobody opened moves nothing because there is
  // no frame to tell. A HIDDEN frame is told too, and that is more than the one frame ever got: it is a
  // live document, it re-reads on its own, and it comes back current instead of stale (card
  // t20261025-165029-f0bb). The postMessage is nearly free; the frame reads on its own schedule.
  if (msg.event === "app") {
    var fwd = framePool.get(appKey(HERE, msg.app));
    if (!fwd) return;
    // **A FRAME WITH NO APP DOCUMENT IS RE-POINTED, NOT MESSAGED** (card t20261027-145404-6a9e). A
    // postMessage is delivered to whatever document is in there, and a "no such app" body has no listener:
    // the announcement that should have brought the app back was the one message it could not hear. So the
    // frame is pointed at its app's CURRENT address instead — the version and the tag it is owed — and that
    // document paints from its kept read (page contract, rule 8) and asks its app once.
    if (!frameIsHome(fwd)) {
      repairFrame(fwd);
      return;
    }
    var win = fwd.el.contentWindow;
    if (!win) return;
    // **AND THE PARTS GO WITH IT** (card t20261024-061052-2740). Not because this page interprets them --
    // it draws no app state at all -- but because the FRAME is the only thing that knows what it has drawn,
    // and a name that stops here is a name that cannot save the frame a read. Absent when the app names
    // none, and `undefined` travelling through `postMessage` is the same as not sending it: the frame reads
    // "no names" as "read everything", which is what it did before this existed.
    win.postMessage(
      msg.parts === undefined && msg.rev === undefined ? { type: "loom/app-changed" } : {
        type: "loom/app-changed",
        ...(Array.isArray(msg.parts) ? { parts: msg.parts } : {}),
        ...(typeof msg.rev === "number" ? { rev: msg.rev } : {}),
      },
      location.origin,
    );
    return;
  }

  // **THE MACHINE HAS TAKEN THE MESSAGE, AND THIS IS THE FRAME THAT EMPTIES THE COMPOSER** (2026-10-21).
  // The box used to be cleared when `wsSend` returned, which says only that the bytes reached the socket --
  // measured, every refusal below happened after the words were already gone. The server answers a send it
  // ACCEPTED with this one, and since 2026-10-22 it echoes the request's own `id` back (`answersOurSend`).
  // Only one message is ever in flight (`sending`), so an answer to anything else is not this page's
  // message -- a frame from before a reload, say, or an older message's -- and is ignored rather than
  // clearing a box it knows nothing about.

  if (msg.type === "sent") {
    // AN ANSWER THAT IS NOT TO THE MESSAGE IN FLIGHT IS STILL AN ANSWER when it answers the one this page has
    // already CALLED A FAILURE: the machine took it, the sentence beside the box was wrong, and this is one of
    // the two places that sentence is taken back (the other is the transcript itself -- see `gaveUp`).
    if (!answersOurSend(msg)) {
      retractTheNotice(msg);
      return;
    }
    const held = sending;
    sending = null;
    theMessageIsTaken(held);
    return;
  }
  // A SEND THE SERVER REFUSED (a file past the cap, one gone with its run): nothing reached the agent, so the
  // words and the chips stay exactly where they are and the reason is said beside them. Nothing is in flight
  // any more either way, so the composer takes the next message.
  //
  // AND SO DO THE PICTURES' BYTES, which is the whole of what "a refusal means the person may press send
  // again" asks for (2026-10-22): the upload happened a moment ago and the machine refused the message, so the
  // only copy of the picture is the blob in IndexedDB. Nothing here deletes it -- `sent` is the only frame that
  // does.
  //
  // AN ANSWER TO SOMETHING ELSE IS NOT ONE. A refusal carries the id of the send it refused, and a refusal
  // that is not ours belongs to an earlier message: acting on it would hand back a composer whose message
  // is still on its way, and the words of THAT message would then be sitting behind another message's
  // error. With nothing in flight a refusal is answered into the box as it always was.
  if (msg.type === "refused") {
    if (sending && !answersOurSend(msg)) return;
    sending = null;
    setComposerBusy(false);
    if (!inp.value.trim()) inp.value = msg.text || "";
    if (!chips.length && lastSent) chips = lastSent.chips;
    saveDraft();
    saveChips();
    drawChips();
    autoGrow();
    say(msg.error);
    return;
  }
  if (typeof msg.maxImages === "number") maxImages = msg.maxImages;
  if (msg.type === "state") {
    // REBUILT FROM THE PAYLOAD, item by item — and an item whose payload is unchanged keeps the node
    // it already has.
    //
    // A diffing renderer COULD disagree with the transcript, and that is true of the one that holds its own
    // model of the conversation and patches it: it is a second account of what was said. This is not that
    // one. Every node is built by
    // renderItem from msg.items and from nothing else, and the only thing that crosses messages is
    // sigs[i], the serialised item that produced the node at index i. Differ by one byte and the node
    // is discarded and rebuilt whole — an item's insides are never partially updated — so the DOM
    // stays the same pure function of the latest payload that it was before.
    //
    // What that buys is node IDENTITY for the items that did not change, which is the entire bug: a
    // text selection anchors to text nodes, so replacing them collapses it. Not sending unchanged
    // state (serve.ts) removes the 4Hz case; this removes the REAL-update case, where an agent
    // appending a reply at the bottom would otherwise wipe a selection made anywhere above it.
    // THEN THE QUEUED ONES: your messages the agent has accepted and not yet read, drawn after the log as
    // your own words, marked. From the payload like everything else (serve.ts reads the root's queue), so
    // when the agent reads one it leaves msg.queued and joins msg.items in the SAME frame: the node at
    // that index is rebuilt once, from queued to ordinary, and nothing is ever drawn twice. The flag is
    // part of the sig, so the rebuild happens exactly when the item stops being queued.
    const shown = msg.items.concat((msg.queued || []).map(function (q) {
      return Object.assign({}, q, { queued: true });
    }));
    // AND THE TRANSCRIPT IS A SEND'S SECOND RECEIPT (see `giveUpOnSend`): a message this page has given up on
    // that the machine's own copy now shows is a message that ARRIVED, so the sentence beside the box is taken
    // back here rather than left standing until some ack that may never come.
    shownNow = shown;
    retractTheNotice(null);
    for (let i = 0; i < shown.length; i++) {
      const it = shown[i];
      const sig = JSON.stringify(it);
      if (sigs[i] === sig && log.children[i]) continue;
      const div = renderItem(it);
      if (log.children[i]) log.replaceChild(div, log.children[i]);
      else log.appendChild(div);
      sigs[i] = sig;
    }
    // A transcript only grows, so this is normally a no-op — but a shorter payload (a cleared or
    // switched conversation) would otherwise strand the nodes past its end on screen.
    while (log.children.length > shown.length) log.removeChild(log.lastChild);
    sigs.length = shown.length;
    // Written only when it CHANGES, for the same reason as the items: assigning textContent replaces
    // the text node even when the text is identical.
    // THE WORD SLOT, and the order of the THREE parts is the design: what the root is doing, then the agent
    // count, then the context reading (Xiaohu, 2026-10-09: the count belongs before ctx). They are ELEMENTS
    // rather than one string because the dots between them are CSS (web_shell_css.ts, #statusrow): a part
    // with nothing to say then leaves no dangling separator, which a joined string cannot avoid. (A fourth -
    // the app socket's refusal count - was here for a day: Xiaohu had it off the row, 2026-10-10.)
    //
    // PARKED FIRST, IN ITS OWN COLOUR, AND JUST THE WORD. The page said nothing at all here while every turn
    // was being refused (Xiaohu, 2026-09-25), and "nothing" reads as "fine" — so it TAKES THE WORD SLOT,
    // where the root's own answer is "idle", and registry (loombot/registry.ts stalled) exists because "idle"
    // alone was the lie.
    //
    // IT TAKES THE STATE, NOT THE REASON. The row is the ONE line that stays on screen, so a TRUNCATED copy
    // of a sentence the transcript already draws in full (.notice.harness, web_shell_css.ts) spends its
    // width on the same interrupt said twice — Xiaohu's report was exactly that, the page showing one
    // sentence twice and the row's half ending "...say wha".
    // So: the state, and how long it has been that way, belong to the row; the sentence belongs to the
    // transcript; and the WHOLE notice stays one hover away in `title` below. A POPUP with room for the
    // reason is a different surface and still gets it — the agent card, drawAgents.
    //
    // OTHERWISE THE ROOT'S OWN STATUS WORD, in the ONE vocabulary: msg.status IS the root worker's status —
    // routes.ts reads root.status, worker.ts derives it from the tree — the same word this page's agent card
    // draws for that root and the CLI draws in its status row and its worker tree. One question, one word,
    // and the row and the card read it from the same frame, so they cannot disagree at an instant.
    //
    // NOT from msg.busy, which is how this line came to say "thinking…" while the card said "running" about
    // the same root at the same moment. busy is a LOSSY PROJECTION of this word — session.busy is exactly
    // "running" or "thinking" (loom/session.ts) — and turning a projection back into a word is where the
    // second, coarser vocabulary came from. It OVERCLAIMED as well: "thinking" is the narrower word, true
    // only while a model response is being generated (loom/worker/worker.ts), so a turn spent RUNNING A
    // COMMAND is "running" and was called thinking regardless.
    //
    // "idle" is the resting state and says nothing this row is for: it is the one thing never dropped from
    // the CLI's row, but this row says what is HAPPENING (a session that holds nothing still collapses it),
    // and where a resting agent is read is the panel's dot and the agent card.
    drawStatusRow(msg);
    // Only autoscroll if the reader was already at the bottom: yanking the view while someone reads
    // back is the single most annoying thing a chat UI does. AND NOT WHILE THE ON-SCREEN KEYS ARE UP:
    // this is the SECOND follower (the first is syncBarSpace), and it is the one Xiaohu saw jump when a
    // state frame arrived while he was typing - an update with no transcript change still ran it.
    // ONE STICK, ONE RULE, AND THE ARRIVING DOCUMENT IS NOT CONDITIONAL (card t20261104-174810-7101):
    // panel.js readerStick is where the gate lives, so this render and a picture's own load cannot disagree
    // about whether a reader who is up gets moved.
    readerStick();
  }
}

/**
 * THE WORD A SESSION'S STATE SPELLS, which is the row's first part and the only one that is about what the
 * MACHINE is doing rather than about numbers.
 *
 * **THE WORD IS THE SERVER'S, DRAWN AS IT IS** (the owner, 2026-11-28: "show the server's word, delete both
 * foldings"). The frame carries the root worker's own status - `thinking` when a provider call is in flight,
 * `running` when a tool is executing, `waiting` when the root is in a `wait()` of its own, `parked`, `idle`,
 * `closed` - and this function's whole job is to hand it back. It used to spell `busy` as `running`, which is the
 * second folding: the machine had already folded `thinking` and `running` into `busy` (`loombot/state.ts`), and a
 * session that was THINKING therefore said `running` here, indistinguishable from one running a command.
 *
 * ONE SILENCE: `idle` says NOTHING - idling is not news, which is the 2026-10-09 decision this line has carried
 * since. `closed` says its word, because the frame for a session with no live agent carries no agent count either
 * and a context of 0 (`loombot/routes.ts` `frameTail`), and a row with three empty parts used to be no row at all
 * (card t20261107-033909-4884).
 *
 * A PARKED SESSION SAYS JUST `parked` - the word alone, with no duration: a row carries the state word and never
 * the time it began, and how long it has been parked is a number nobody acts on (the owner, 2026-11-06 and again
 * 2026-11-28). `panelParked` owns that shape.
 */
function wordFor(at) {
  if (at === null || at === undefined) return "";
  if (at.state === "idle") return "";
  if (at.state === "parked") return panelParked(at.since);
  return String(at.state);
}
/**
 * THE ROW'S WORD ALONE, RE-DERIVED FROM WHAT THIS PAGE HAS LEARNED - for the three moments when no
 * conversation frame is coming to draw it (card t20261107-033909-4884).
 *
 * WHAT IT REPLACED, and why an empty slot was wrong in each case:
 *
 *   1. `onOpen` WROTE "" HERE. Every reconnect - a laptop lid, a phone coming back to the tab, a tunnel
 *      re-dialling - threw the word away, and the word is refilled by a `peer:state` frame, which is sent
 *      ONCE PER TRANSITION (`loombot/state.ts` SessionStates: the first observation is a baseline and sends
 *      nothing). So a session that is PARKED and stays parked never sent another one, and the word was gone
 *      until a reload re-read the row.
 *   2. A `sessions` FRAME carries this session's row, state and all (`panelRowState`), and the row above the
 *      composer did not read it: the panel learned `closed` and the row went on saying whatever it said
 *      before - or, after the frame that emptied it, nothing.
 *   3. A FULL READ does the same through `panelLearnState`, which is where a page that loaded AFTER a
 *      transition gets its state at all (a baseline sends no frame).
 *
 * The word is written only when it CHANGES, for the reason the items are: assigning textContent replaces the
 * text node even when the text is identical.
 */
function drawWord() {
  const at = panelStateOf(HERE);
  const word = wordFor(at);
  // The COLOUR is the parked state's, and it belongs with the word: `closed` and `idle` are not warnings.
  const stCls = at !== null && at.state === "parked" ? "stalled" : "";
  statusRow.set({ word, cls: stCls });
}
/**
 * THE STATUS ROW'S WORD SLOT, DRAWN FROM THE SESSION'S STATE (card t20261104-060017-0253).
 *
 * IT USED TO READ `msg.status`, `msg.busy` AND `msg.stalled` OUT OF THE CONVERSATION FRAME, and that is the
 * duplicate this change deletes: those three were the session's state, the frame's key included them, and a turn
 * that only changed its state therefore re-sent and re-compressed a whole transcript. The word comes from
 * `panelStateOf` now — the one map the state frames fill — and the frame is left carrying the transcript, the
 * queue, the agents and the token counts, which is what this page DRAWS.
 *
 * PARKED KEEPS ITS TWO WORDS AND ITS TWO COLOURS. The row is the ONE line that stays on screen, so it says the
 * state and HOW LONG it has held ("waiting for 4m", from the frame's `since` and this page's own clock); the
 * REASON stays in `msg.stalled` — a notice in the transcript, drawn in full a few lines above — and its whole
 * text stays one hover away in `title`. A raw `idle` says nothing this row is for: what a person needs from it is
 * "nothing is happening" vs "it is running" vs "it is waiting for you".
 *
 * `msg` IS STILL THE FRAME'S ARGUMENT because the context reading, the agents and the failure's words are its
 * content; ONLY the word slot changed hands. `lastStatusMsg` is kept so that a state frame — which carries no
 * transcript at all — can redraw this one line without drawing the conversation again.
 */
function drawStatusRow(msg) {
  lastStatusMsg = msg;
  const at = panelStateOf(HERE);
  const word = wordFor(at);
  // THE CONTEXT READING is a SESSION fact, not a connection one, which is why it has an element of its own:
  // a word like "disconnected — retrying…" used to wipe it, because assigning textContent to the one element
  // replaced everything on the line.
  const ctxText = msg.context
    ? "ctx " + tokens(msg.context) +
      (msg.contextLimit ? "/" + tokens(msg.contextLimit) : "")
    : "";
  // The COLOUR and the full text as a tooltip: the short form is what fits on one line, and the whole notice is
  // in the log a few lines above — but a reader hovering the status row should not have to hunt.
  const stCls = at !== null && at.state === "parked" ? "stalled" : "";
  stalledTitle = msg.stalled ? noticeText(msg.stalled.text) : "";
  applyStatusTitle();
  const changed = status.textContent !== word;
  statusRow.set({ word, cls: stCls });
  // Showing or hiding the line changes the bar's height, so the log's reservation changes too.
  if (changed) syncBarSpace();
  if (ctxEl.textContent !== ctxText) {
    ctxEl.textContent = ctxText;
    syncBarSpace();
  }
  // The count hides when the rest of the row is empty and only ONE agent is live: "1 agent" on its own is not
  // worth a line, which is why the test is on the rest of the row and not on the count.
  drawAgents(msg.agents, word || ctxText, msg.stalled, msg.model);
  // A BOOLEAN, DERIVED HERE FROM THE WORD - the one reader that genuinely needs one: the panel's Interrupt item
  // enables on it, and "is there a turn to stop" is a question a boolean answers. `thinking` and `running` are the
  // two halves of a turn, and the projection lives at this reader rather than in the frame everything else is built
  // on (`loombot/state.ts` `isTurn` is the machine's copy of the same line).
  setTurnBusy(at !== null && (at.state === "running" || at.state === "thinking"));
}
/** THE LAST CONVERSATION FRAME, so a state frame can redraw the status row alone (see `drawStatusRow`). */
let lastStatusMsg = null;

/**
 * A notice's text as the PAGE says it: without the "[loom] " marker.
 *
 * The same strip the server does for a notice ITEM (web_items.ts), here because the status row and the card
 * get the text as it was recorded — verbatim, which is what a record is for. The marker tells the MODEL who
 * is speaking; a row already drawn in loom's colour, saying "parked", does not need it, and a real browser
 * is what caught it reading "parked — [loom] provider error: …".
 */
function noticeText(text) {
  const s = String(text || "");
  return s.startsWith("[loom] ") ? s.slice(7).trim() : s.trim();
}
// A TIMESTAMP ON AN ITEM: the time, and the DATE beside it whenever the item is not from today. A bare
// 9:09:27 AM on a notice from two days before read as this morning, over a root that was working
// (2026-09-28). Every transcript timestamp the page draws goes through here; the status row keeps ago().
// The year only when it is not this year, so the common case stays short.
function stamp(at) {
  // NO INSTANT, NO STAMP: `at` is optional on a harness notice (loombot/web_items.ts), and new Date(undefined)
  // is Invalid Date - which the page would print as those two words. An empty stamp is the absence said.
  if (typeof at !== "number" || !isFinite(at) || at <= 0) return "";
  const d = new Date(at), n = new Date();
  const time = d.toLocaleTimeString();
  if (d.toDateString() === n.toDateString()) return time;
  const opts = { month: "short", day: "numeric" };
  if (d.getFullYear() !== n.getFullYear()) opts.year = "numeric";
  return d.toLocaleDateString(undefined, opts) + " " + time;
}
/**
 * THE AGENT COUNT beside the context reading, and the card under it. Everything here is loombot's own
 * aggregate (loombot/agent_stats.ts): the frame carries it, this only draws it, and nothing is derived from
 * the transcript.
 *
 * The count is LIVE agents: the root plus every sub-agent at any depth that has not ended. The card lists
 * the root and every live agent, then the most recently ended few -- drawn in the "ended" class, the grey
 * that says this one has stopped -- so a finished child's rate stays. It is NOT the whole history: loombot
 * caps the ended rows (agent_stats.ts, ENDED_AGENTS_SHOWN) and counts what it left out, which is one row
 * at the bottom saying "and 9 ended earlier". (Xiaohu, 2026-10-05: the popup had 16 rows, 13 of them
 * ended, under a footer reading "4 agents" -- the run's history drawn as if it were state.)
 *
 * CACHE HIT RATE, as loombot defines it: tokens read from the cache divided by ALL input tokens of that
 * agent's requests (cache reads + cache writes + uncached input), summed over the run first. Token-
 * weighted, not an average of per-request percentages. null is a provider that reported no cache fields
 * and is drawn as a dash, never as 0%. The compaction line is the same rate over every compactor fork's
 * requests together, with how many compactions there were.
 *
 * Shown once the line has something else to say, or when there is more than one agent: a session before
 * its first turn still collapses the status row entirely. Redrawn only when the aggregate CHANGES, for
 * the reason the items are: replacing nodes under a pointer that is reading them is what flickers.
 */
function drawAgents(ag, st, stalled, model) {
  const show = !!(ag && ag.agents && (st || ag.live > 1));
  if (agentsEl.hidden !== !show) {
    agentsEl.hidden = !show;
    syncBarSpace();
  }
  if (!show) return;
  // The stall is part of the signature, or a card already drawn would keep saying "idle" about an agent
  // that has since been parked by a failed turn.
  const sig = JSON.stringify([ag, model || null, stalled || null]);
  if (sig === cardSig) return;
  cardSig = sig;
  agentCount.textContent = ag.live + (ag.live === 1 ? " agent" : " agents");
  const rate = (c) => c === null || c === undefined ? "—" : Math.round(c * 100) + "%";
  // textContent only: an agent's NAME is chosen by a model, and this page never builds markup from that.
  const cell = (text, cls) => {
    const d = document.createElement("div");
    d.textContent = text;
    if (cls) d.className = cls;
    return d;
  };
  agentCard.textContent = "";
  agentCard.appendChild(cell("agent", "head"));
  agentCard.appendChild(cell("status", "head"));
  agentCard.appendChild(cell("cache hit", "head rate"));
  for (const a of ag.agents) {
    const dim = a.ended ? "ended" : "";
    agentCard.appendChild(cell(a.name, dim));
    // THE WORD ALONE, AND THE REASON IN THE HOVER (Xiaohu, 2026-10-24). The cell used to read
    // "idle - provider error: the model did not respond within 120s - the request was ...", which is a
    // paragraph in a table cell: at the panel width it wraps to ten lines, it pushes the columns beside it,
    // and it buries the one word a person scans for. THE COLOUR is how a row says something is wrong - the
    // `stalled` class - and the account own sentence is the `title`, which is where a detail belongs when the
    // row has to stay a row.
    //
    // AND THE WORD IS STILL ONE VOCABULARY. `idle` is true of the worker - nothing moves without you - and
    // it is not an answer to "is anything wrong"; that answer is now the colour and the hover rather than a
    // second clause in the cell. The old reading joined the reason to the word so the word alone would not
    // look calm; a colour does that job without costing the column.
    const why = a.root && !a.ended && stalled ? stalled.text : null;
    // AND THE WORD IS THE STALLED WORD, NOT THE WORKER'S: the status row says `parked - 4m ago` and the card
    // saying `idle` beside it is two answers to one question. Same word, same reason in the hover.
    const scell = cell(why ? "parked" : a.status, why ? "stalled" : dim);
    if (why) scell.title = noticeText(why);
    agentCard.appendChild(scell);
    agentCard.appendChild(cell(rate(a.cache), (dim + " rate").trim()));
  }
  // THE ROWS THE CARD DOES NOT DRAW. The cap is loombot's (agent_stats.ts) and this is the one row that
  // accounts for it: without it a long history would read as a run that only ever had a few agents, and
  // the count beside the context reading is live agents and says nothing about the rest. The number is
  // the payload's, not counted here -- the card never walks the transcript for anything.
  if (ag.endedEarlier) {
    agentCard.appendChild(cell("and " + ag.endedEarlier + " ended earlier", "earlier"));
  }
  // THE MODEL THE WHOLE SESSION RUNS ON, ONE LINE, NOT ONE PER ROW (Xiaohu, 2026-10-11: model 是整个 session
  // 的，所以显示一行就好，不要每个 agent 显示一行). It sits immediately ABOVE the compaction line on purpose:
  // that line is a cache-hit rate, and a hit rate is a fact about a model and its provider (the prompt cache
  // TTL and the window are theirs), so the number and the thing it is about are read together.
  // A CHILD AGENT MAY RUN ON ANOTHER PROVIDER: startWorker.agent takes one, and a child that names none
  // inherits its PARENT rather than the root (tests/subagent_provider_test.ts). This line is therefore the
  // SESSION model - what the root runs on - and deliberately not a claim about every row above it.
  if (model) agentCard.appendChild(cell("model: " + model, "model"));
  const n = ag.compaction ? ag.compaction.count : 0;
  agentCard.appendChild(cell(
    n
      ? "compaction: " + rate(ag.compaction.cache) + " cache hit over " + n +
        (n === 1 ? " compaction" : " compactions")
      : "compaction: none yet",
    "compaction",
  ));
}
/**
 * RECONNECT, with a backoff. A phone suspends a backgrounded tab and the socket dies with it, so without
 * this the page you come back to is dead until you reload — and the page cannot tell you that, because the
 * only thing it says is "disconnected".
 *
 * Safe because every frame is the WHOLE state: serve.ts pushes items, busy and context together and the
 * renderer is a pure function of the latest payload, so a reconnection needs no catch-up protocol. It just
 * gets the next frame and draws it.
 *
 * 1s doubling to 15s, and the status line SAYS it is retrying: a silent retry loop and a dead page look the
 * same from the sofa.
 */
let backoff = 1000;
// FORGOTTEN IS FOR GOOD. Before retrying, the page ASKS: a plain GET of its own socket path, which loombot
// answers 404 for a session it no longer holds and 426 for one it does, starting nothing either way
// (routes.ts). Ids are never reused, so a 404 cannot come right later, and retrying it forever behind
// "disconnected" was a tab that never said why. Anything else — a server that is down for a restart, a 426,
// a 401 — is retried exactly as before: only the one answer that means gone ends the loop.
// Stopping needs no flag: no retry is scheduled, so no socket is built, so nothing closes again.
// A close with 4404 is loombot saying it outright — the session was DELETED while this tab was on it
// (routes.ts, the delete route) — so there is nothing to ask.
function onClose(e) {
  // STOP TOO. It is enabled by the last frame's busy, and a dead socket leaves that frame standing: the
  // menu offered to stop a turn in a session that may no longer exist. Re-enabled by the next frame.
  setTurnBusy(false);
  // A DELETED SESSION IS NOT A LOST LINK: nothing on the other side can answer and there is nothing to dial,
  // so the words are handed back and the page says the one thing it knows (`deleted`). There is no frame to
  // put back into a socket that will never open.
  if (e && e.code === 4404) {
    sending = null;
    setComposerBusy(false);
    forgetSession(HERE);
    return deleted();
  }
  // **A SESSION THIS PAGE HAS ALREADY BEEN REFUSED IS NOT ASKED ABOUT AGAIN** (card t20261106-181205-staletab).
  // The refusal above is what closed this socket, so this close is the ECHO of an answer and not a question;
  // without this line the drop would ask once more about a session it had just been told is gone.
  if (goneFromPanel(HERE)) return;
  // **A SOCKET THAT DIES TAKES NEITHER THE MESSAGE NOR THE ID** (card t20261028-195314-f5bf, finding R3).
  //
  // This was a SECOND recovery rule: the words were handed back, the id was thrown away, and the next Enter
  // minted a NEW one -- a second message for a press the machine may already have taken, which is the
  // duplicate the report is about. Meanwhile `retryTheSend` answered the same event by re-sending under the
  // id it still held, so which of the two a person got depended on whether the close arrived before or after
  // the four-second clock. There is one rule now, and it is the retry's: a frame that HAS left this page goes
  // back on the wire under the id it already has (`putTheFrameBack`, and R1 makes that harmless however many
  // times it happens); a frame that has NOT left is simply kept, because `onOpen` is about to carry it.
  //
  // Either way the page keeps waiting and keeps the composer, so the clock already armed owns what happens
  // next: the ack, or `giveUpOnSend`'s one sentence, or another close. Nothing is said here.
  putTheFrameBack(sending);
  // AND THE SAME QUESTION WHERE A CLOSE IS RETRIED: a page whose link is settled says so, and a page that is
  // merely re-dialling still says `connecting…` (see the note at this file's first status word).
  sayLink();
  // **THE QUESTION IS ASKED THROUGH `authedFetch`, AND THAT IS THE FIX FOR THE OWNER'S THIRD CONSOLE LINE**
  // (card t20261106-181205-staletab). It was `platform.send` — a raw GET — so a browser whose cookie had
  // run out met it with the guard's 401, which is not 404, so the page RETRIED: one socket and one GET per
  // backoff, for ever, on a session nobody had. Through `authedFetch` a 401 is the renewal the panel's own
  // reads already do, and the question is asked once more with a live cookie — which answers 404 for a
  // session that is gone, 426 for one that is not. A renewal that cannot help has already sent the page to
  // the door, and that is the one case with nothing left to say.
  //
  // AND THE ANSWER IS READ AS WHAT IT SAYS ABOUT THE SESSION (`refusalKind`), not as a single status: 404 is
  // gone, 403 is a browser this machine will not serve, and both END the retrying. Everything else — a 426,
  // a 5xx, a wire that failed — is a machine that is merely not answering yet, and is retried exactly as it
  // always was. That half must not regress: a loombot restart is the ordinary way to see it.
  authedFetch(new URL(ws.url).pathname, { cache: "no-store" }).then(
    function (r) {
      // A NULL IS THE PAGE ON ITS WAY TO THE DOOR (`authedFetch` has sent it there): nothing to dial.
      if (r === null) return;
      var kind = refusalKind(r.status);
      if (kind !== null) return pageRefused(HERE, { kind: kind, said: "" });
      retry();
    },
    function () {
      retry();
    },
  );
}
/**
 * ONE PLACE A REFUSAL ABOUT A SESSION IS ACTED ON (card t20261106-181205-staletab).
 *
 * THE THREE KINDS ARE THE SERVER'S (`client/panel.js` `refusalKind`) and the three consequences are not
 * the same consequence, which is the whole content of this function:
 *
 *   gone         the machine does not have this id. The tab, the row and every saved list keyed by it go in
 *                the SAME step, and the page says the one sentence it has for it. No retry, ever.
 *   not-allowed  the machine has it and will not serve it to THIS browser. The tab STAYS (it is not gone),
 *                the sentence is different, and there is still no retry: an answer does not become a
 *                different answer by being asked again.
 *   signed-out   `authedFetch` could not renew, so it has already sent the page to the door. Nothing here.
 *
 * NOTHING IS SAID ABOUT A SESSION THIS PAGE IS NOT ON: a refusal answered for the session somebody has just
 * left is the tab strip's business, and a sentence about it in the composer would be a sentence about a page
 * nobody is reading.
 */
function pageRefused(id, refusal) {
  // THE TAB AND EVERY SAVED LIST KEYED BY IT, IN THE SAME STEP AS THE REFUSAL — and only for `gone`: a
  // session this browser may not reach is one whose address is still worth having.
  if (refusal.kind === SESSION_GONE) forgetSession(id);
  if (id !== HERE) return;
  // **NO RETRY, FOR ANY REFUSAL.** The backoff clock is for a LOST LINK — a machine restarting, a tunnel
  // coming back — and a refusal is an ANSWER about a session: nothing on the other side changes by dialing
  // it again, and the page that does is one socket and one GET per redraw for ever (the owner's console).
  if (retryTimer !== null) {
    clearTimeout(retryTimer);
    retryTimer = null;
  }
  if (refusal.kind === SESSION_GONE) {
    // THE SOCKET THE SWITCH HAS ALREADY OPENED IS DROPPED rather than left to fail on its own: a switch
    // connects ONCE and drops on refusal (`switchTo`), which is what keeps one press to one handshake, and
    // `goneFromPanel` is what stops the next press opening another at all.
    try {
      ws.close();
    } catch { /* already closed, or never opened */ }
    return deleted();
  }
  // THE MACHINE'S OWN WORDS WHEN IT SPOKE (`no such session: <id>`, the door's refusals), the page's own
  // when the status is all there is. Both are sentences a person can act on; neither is a retry.
  statusRow.set({
    word: refusal.said || SESSION_SAID[refusal.kind] || SESSION_SAID[SESSION_NOT_ALLOWED],
  });
}
function deleted() {
  // **A PAGE THAT HAS NO SESSION CANNOT HAVE HAD ONE DELETED** (2026-11-06, card t20261106-151811-c2ab). HERE is
  // this page's session id, or `new` on every address that has none - /, /settings and its two siblings. A 404
  // on such a page is an answer about an ADDRESS and not about a session, and saying 'deleted' there told the
  // owner of a machine that had never created a session that one had been taken away from him. The socket is
  // asked at the right path since `socketBase` (panel.js) and this case should not arrive at all any more; it is
  // kept because the sentence has to be TRUE rather than merely unreachable - the machine's own word for a page
  // that has concluded something is `linkSaid`, and no session is claimed either way.
  if (HERE === "new") {
    statusRow.set({ word: platform.linkSaid() || "not connected" });
    return;
  }
  statusRow.set({ word: "this session was deleted — start a new one from the panel" });
}
function retry() {
  // ONE RETRY IN FLIGHT: a socket that closes twice before its delay is up is still one rebuild, and a rebuild
  // that a link-up has already made (`replaceSocket`) cancels this one - the reason there is a timer to hold at
  // all rather than a bare `setTimeout`.
  if (retryTimer !== null) return;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    replaceSocket();
  }, backoff);
  backoff = Math.min(backoff * 2, 15000);
}
// **Anything sent before the socket opens is QUEUED, not dropped.** On loopback the socket is open within a
// millisecond and this never mattered; over a real network — measured against loombot in a k8s pod, reached by
// port-forward — the first keystroke arrived while the socket was still CONNECTING and threw
// "Failed to execute 'send' on 'WebSocket': Still in CONNECTING state", losing the message silently.
const pending = [];
function wsSend(obj) {
  const frame = JSON.stringify(obj);
  // **A LINK THAT IS NOT A LINK IS HANDED NOTHING** (cards t20261028-042133-a642 / c1de). The socket can say
  // OPEN while the relay link under it carries nothing -- the zombie of a suspended phone -- and a frame given
  // to it is simply gone. So the ONE predicate is asked first (`platform.linkIsDead(false)`: the page's own
  // facts, with no evidence of its own to add), and a frame that meets a dead link waits in `pending` for the
  // next open, which is exactly what a frame written before the socket was up has always done. On the
  // machine's own page the answer is always false (`client/platform.js` `linkIsDead`), because there the
  // socket IS the link and its death arrives as a close.
  if (!platform.linkIsDead(false) && ws.readyState === WebSocket.OPEN) ws.send(frame);
  else pending.push(frame);
  // THE STRING COMES BACK, and it is THE RECORD of whether this frame left this page: `wire` is compared
  // against `pending` by the one predicate every recovery path asks (`frameLeftThisPage`), and this function
  // is the only place that decides which of the two a frame goes to.
  return frame;
}
// **An INTERRUPT is never queued.** It means "stop the turn I am looking at", which exists only on the
// socket it was aimed at: queued across a reconnect, it would be flushed into whatever turn the NEXT
// session is running -- possibly a restarted loombot's first -- and stop that as "interrupted by you".
// So it is sent on an open socket or dropped, and Stop is disabled while there is none (onClose).
function sendNow(obj) {
  if (ws.readyState !== WebSocket.OPEN) return false;
  ws.send(JSON.stringify(obj));
  return true;
}
/**
 * ═══ ONE MESSAGE, ONE FRAME, ONE ANSWER TO ITS LOSS (card t20261028-195314-f5bf, findings R2 and R3) ═══
 *
 * THE REPORT: "no answer from the machine -- your message is still in the box, and Enter sends it again",
 * and then the message arrives twice. R1 (`5de0cd5`, `loombot/routes.ts` `alreadySent`) made a REPEAT UNDER THE
 * SAME ID harmless -- the machine answers it again and delivers nothing -- so the duplicate that is left is
 * the page minting a SECOND id for one press. That had two routes, and both were a second writer for one fact:
 *
 *   the timeout   `giveUpOnSend` said "still in the box" while the frame was ALSO still in `pending`, so the
 *                 next `onOpen` flushed it behind the person's back (R2);
 *   the close     `onClose` handed the words back and dropped the id while `retryTheSend` re-sent under the
 *                 same id -- two answers to "the socket died with a frame on it" (R3).
 *
 * THE RULE, and each function below is one half of it:
 *
 *   - `wire` IS THE ONE RECORD of whether this message has left this page, because `wsSend` is the one place
 *     that decides between `ws.send` and `pending`. No second flag, and no reading of `sending` itself.
 *   - A frame that has LEFT and not been answered goes back on the wire UNDER ITS OWN ID
 *     (`putTheFrameBack`, called by the close and by the retry alike - that is what makes them one rule).
 *   - A frame that has NOT left is left alone: `onOpen` flushes it and its ack comes then. A second copy of
 *     it would be exactly the duplicate this section removes.
 *   - THE END OF THE WAIT MAKES THE COMPOSER THE ONLY COPY: `giveUpOnSend` takes the frame out of `pending`
 *     BEFORE it says the words are in the box, so the sentence and the state are one fact.
 *
 * WHAT A PERSON SEES, in all three shapes -- the link died before Enter, during the send, or after it: one
 * message, exactly once.
 */
/** Has this message left this page? The one question, asked of the one record (`wsSend`'s return). */
function frameLeftThisPage(held) {
  return held !== null && held.wire !== "" && pending.indexOf(held.wire) < 0;
}
/**
 * THE FRAME ONE SEND IS: the id it minted, the words, the chips, and nothing else. Spelled ONCE, for the same
 * reason `wire` is the one record: every attempt at one message has to be the same frame, or the machine
 * reads two messages out of one press.
 */
function frameFor(held) {
  const frame = { type: "send", id: held.id, text: held.text };
  if (held.uploads && held.uploads.length) frame.uploads = held.uploads;
  return frame;
}
/**
 * THE ONE ACT FOR A FRAME THAT HAS LEFT THIS PAGE AND NOT BEEN ANSWERED: put it back on the wire, under the
 * id it already has. `wsSend` queues it when the socket is not open yet, which is where a frame goes while
 * the link is being repaired, and `onOpen` carries it from there.
 *
 * A FRAME THAT HAS NOT LEFT IS NOT TOUCHED. It is in `pending`; `onOpen` flushes it and its ack comes then.
 * Queueing a second copy here would be the duplicate this section exists to remove.
 */
function putTheFrameBack(held) {
  if (!frameLeftThisPage(held)) return false;
  held.wire = wsSend(frameFor(held));
  return true;
}
function onOpen() {
  // NOT `""`: THE WORD THIS PAGE ALREADY HAS IS STILL TRUE AFTER A RECONNECT, and a `peer:state` frame will
  // not come to say it again for a session that has not changed (see `drawWord`). Before the first frame of
  // a fresh load there is nothing to say and this writes nothing, which is exactly what the old line did.
  drawWord();
  // Reset on a SUCCESSFUL open, not on the attempt: a flapping connection must not walk the delay back to
  // one second every time it half-connects.
  backoff = 1000;
  // **THE PAGE ASKS TO BE NUDGED, ON EVERY OPEN** (2026-10-19, card t20261019-213042-a6d0). loombot does not
  // push the session list at a conversation socket that has not asked (`loombot/routes.ts`, the `watch` branch
  // in that socket's own handler), which is what keeps every other reader of this socket — a test, a client
  // that predates this — seeing exactly the frames it saw before. Asking twice is harmless: a socket is in
  // the set once, and the answer to `watch` is nothing at all; the two reads below are the answer.
  // AND, IN THE SAME FRAME, WHETHER THIS PAGE CAN INFLATE A STATE FRAME (2026-10-24, card `f41b`). The field
  // is present only when the answer is yes, so its absence is what an old machine - and an old page - mean by
  // "no": nothing here has to be read by a server that predates it.
  wsSend(CAN_INFLATE ? { type: "watch", inflate: true } : { type: "watch" });
  while (pending.length) ws.send(pending.shift());
  // **THE FIRST MESSAGE OF THIS SESSION, IF THE PICKER HANDED ONE OVER** (2026-10-22, card
  // t20261022-043219-09eb): the record is read and removed here, everything queued before the link came up has
  // gone, and this is the ordinary send — one frame, words and picture ids together.
  sendHeld();
  // **AN OPEN SOCKET IS THE CATCH-UP PROTOCOL** (2026-10-19, card t20261019-213042-a6d0). A RECONNECT is
  // where a nudge really can be missed: the socket was closed, the server's per-socket record died with it,
  // and whatever moved in the meantime was announced to nobody. So both lists are asked for again here — the
  // same two reads the page makes as it loads, and the reason a repeated pair at load (the load's, and this
  // one) is worth its two tunnel exchanges rather than a flag that tries to tell the first open from the rest.
  refreshPanelUnlessSwitched();
  refreshTabs();
}
/* ════════════════════════════════════════════════════════════════════════════
   WHICH SESSION THIS PAGE IS SHOWING IS SAID TO NOBODY (2026-11-10, card t20261110-051705-1fd2).

   IT USED TO FEED ONE THING: the relay's acknowledgement of one message, which named the conversation on screen
   so that a page watching A could not silence B (`platform.showing`, `platform.relay.js`). That whole exchange is
   deleted, and the reason is the relay's: a websocket `send` is fire-and-forget, so the edge knows the socket was
   OPEN and never that bytes arrived or that anybody read them. One round trip per message per visible page bought
   an answer that only matters once per state transition, and it is gone.

   WHAT DECIDES A BANNER NOW IS THE RELAY'S OWN OBJECT (`loom-hq` `apps/loom-relay/object.ts` `machineSaidState`,
   card t20261110-160449-671c): a state frame the machine put words on is handed to the account only while THIS
   device's object holds no browser socket - and a Durable Object is PER DEVICE, so that count IS "a browser is
   attached to this machine", which is why nothing is written down anywhere. A phone banners while a laptop shows
   the same session (the owner's ruling `不要跨设备静音`), and NOTHING IS POSTED FROM HERE: a websocket `send` is
   fire-and-forget, so this page has no honest way to say it is looking.

   THE TWO EARLIER DELETIONS ARE WHY THERE IS NOTHING LEFT TO POST: the `{loom:"showing"}` message, and the
   heartbeat behind it, went on 2026-11-01 when neither worker had a `message` listener.
   ════════════════════════════════════════════════════════════════════════════ */

// Height follows content, so a long message wraps into a growing box instead of scrolling sideways.
// Reset to auto first: scrollHeight only shrinks if the element is allowed to.
// 48153 -> 48.2k. Tokens are read as a magnitude, never counted exactly — same rule as the CLI row.
function tokens(n) {
  if (n < 1000) return String(n);
  if (n < 100000) return (n / 1000).toFixed(1) + "k";
  return Math.round(n / 1000) + "k";
}

// RE-MEASURE THE COMPOSER. The two measurements live with the box now (barHidden and syncBarSpace, in
// PANEL_JS); this is the conversation own reason to run them again -- the app panel folding puts back on
// screen a bar whose height nobody has reserved room for yet. The rule they rest on (a hidden bar is not a
// short bar, and zero is not a measurement) is documented there, beside the guard.
function remeasureComposer() {
  autoGrow();
  syncBarSpace();
  // requestAnimationFrame is missing from the DOM fake, which is why it is asked for rather than assumed.
  if (typeof requestAnimationFrame === "function") {
    requestAnimationFrame(() => {
      autoGrow();
      syncBarSpace();
    });
  }
}

// THE COMPOSER ITSELF IS NOT HERE ANY MORE (2026-10-06): the box, its growth, its draft and the IME rule
// are in PANEL_JS (client/panel.js), because BOTH pages inline that string and this one only ever reached
// the conversation page. inp, log, bar, HERE, atBottom, autoGrow, saveDraft, edited, DRAFT and imeEnter are
// declared there, above this text and in the same module scope. What stays here is what only a conversation
// has -- the socket, the chips, the renderer, the app panel -- and the calls into those functions (onFrame,
// send, killRange).
// ATTACHMENT CHIPS: an image (or a PDF) pasted or dropped into the composer, removable before send
// (tracking:images-attach-in-markdown-out, build step 3).
//
// **A PASTE IS BYTES IN THIS BROWSER, AND THE MACHINE IS NOT TOLD UNTIL THE MESSAGE IS SENT** (2026-10-22,
// card t20261022-030939-c6a3). It used to POST at the paste and keep {id, kind, name} -- a POINTER -- and
// Xiaohu's report is exactly what that costs: paste an image, send NOTHING, press refresh, and the words come
// back while the picture cannot, because a restored pointer can only re-GET a path. The file was on the
// machine the whole time, belonging to no message at all.
//
// So the draft holds the BLOB (IndexedDB, "client/draft.js": a few MB of base64 would be over sessionStorage's
// quota, and that is the same origin the panel's session lives on), the chip's thumbnail is
// URL.createObjectURL of those bytes with NO FETCH in it, and POST /session/<session>/upload happens AT THE SEND --
// one per attachment, with the ids going into frame.uploads where the machine always expected them.
//
// **THE ONE COST, ACCEPTED KNOWINGLY: THE SIZE AND TYPE REFUSALS MOVE FROM THE PASTE TO THE SEND.** At the
// paste there is no server to ask, so a file the machine will not take becomes a chip that draws happily and
// is refused when the message goes; the machine's own sentence then arrives as the socket's "refused", and
// the bytes are KEPT, because a refusal means the person may press send again. What IS still refused at the
// paste is the count cap below, which is this page's own arithmetic and needs nobody to ask.
var chipsEl = document.getElementById("chips");
var composerMsg = document.getElementById("composermsg");
// THE DRAFT KEY: the words are in PANEL_JS's own draft and the list of pictures is here, both under one
// prefix, so a session's composer is one slot a person can lose in one way (client/panel.js DRAFT).
var CHIP_KEY = "loom.chips.";
var CHIPS = CHIP_KEY + HERE;
var chips = [];
// The one image budget, --max-inline-imgs, as the server reports it in every state frame. The send checks it
// again (the machine refuses there): this copy only stops the fifth paste becoming a sixth chip.
var maxImages = 4;
// HOW MANY PASTES ARE STILL BEING READ. A file's first bytes are awaited to know how to DRAW it, and its bytes
// are awaited into IndexedDB, so the cap has to count them beside the chips already made.
var attaching = 0;
// THE DRAFT IS READ BEFORE ANYTHING MAY BE SENT: a chip whose bytes have not arrived yet has nothing to put
// in a message, and a send in that window would carry the words alone.
var chipsLoading = true;
// Whatever was last sent with chips, so a message the server REFUSES comes back into the composer whole.
var lastSent = null;
/**
 * THE ONE MESSAGE HANDED TO THE SOCKET AND NOT YET TAKEN BY THE MACHINE (2026-10-21). `wsSend` only means
 * the bytes left this page: the server can still refuse the message -- no session, a channel already closed,
 * a pasted file gone with its run -- and the composer used to be cleared the instant it went out, so the
 * person's words were gone before anything said they had been refused. So a send CLEARS NOTHING now: it
 * records itself here, the composer empties on the server's own `sent` (onFrame), and a `refused` leaves the
 * words and the chips where they are.
 *
 * **IT IS CORRELATED BY `id`, WHICH THIS PAGE MINTS** (2026-10-22, card t20261022-030129-84c5). It used to
 * be correlated by the message ECHOED back, and that is a correlation with no owner: two copies of the same
 * words are one string, so an answer could not say which of them it was, and any difference at all between
 * what went out and what came back -- one character, one normalisation, a daemon that rewrote what it
 * stored -- left `sending` set with nothing able to clear it. The consequence was not subtle: the composer
 * refused every later message for good. An id cannot be ambiguous and cannot drift, because the page makes
 * it and the server hands the same string back.
 *
 * Measured in the rig (`test/browser-test`): on a clean link the old echo was byte-identical to what was
 * sent, so this was never a mismatch on the happy path -- what hangs the composer is an answer that never
 * comes at all, which is why `SEND_DEADLINE_MS` below is the other half of this fix.
 *
 * `wire` is the exact string `wsSend` produced, because a socket that dies has to tell a frame it never
 * handed over -- still queued, it goes out on the next open and is still worth waiting for -- from one it
 * had, whose answer can never come (onClose).
 *
 * AND THE WAIT IT BELONGS TO HAS TWO CLOCKS, NOT A CHAIN (`SEND_DEADLINE_MS` and `SEND_CEILING_MS` below):
 * neither arms the other, so what a person waits is a number rather than the sum of whatever the page happened
 * to do in between.
 */
var sending = null;
/**
 * THE SEND THIS PAGE HAS ALREADY CALLED A FAILURE, kept ONLY so that the failure can be RETRACTED (see the
 * section beside `giveUpOnSend`). `null` unless a sentence is standing: the id it minted, the words it holds,
 * the chips it carried, and `had` -- the transcript's own count of those words at the press.
 */
var gaveUp = null;
/**
 * THE UPLOAD PHASE OF A SEND: the window between the press and the frame, and the only part of a send that is
 * not on the socket yet. `sending` cannot cover it -- it means "a message is on the wire, waiting for its
 * answer", and setting it earlier would hand a half-made send to `answersOurSend` and to `onClose`.
 */
var goingUp = false;

/**
 * THE TWO NUMBERS BETWEEN AN ENTER AND A SENTENCE (card t20261028-235452-8112, finding R4 of
 * `docs/relay-review-2026-10-28.md`). Eight deadlines sat between a press and an ack; three were this file's,
 * and two remain, each answering one question a person can ask about their own message.
 *
 * `SEND_DEADLINE_MS` IS "HAS IT GONE QUIET?" -- the send's own wait on the wire. The ack is a LOCAL act with
 * no model time in it: loombot opens the session's agent if it is not running (the one slow part -- a process
 * spawn), hands it the message and answers on the same socket. Measured on loopback, `send` out to `sent`
 * back, in 10-30 ms; a page on the relay adds a round trip, a few hundred. Four seconds is a hundred times
 * that. When it runs out the page does not give up: it ASKS the link (`sendTimedOut`), which is the one thing
 * the old fifteen-second wait could not do.
 *
 * WHAT THE DEADLINE STILL EXISTS FOR, measured in the rig on 2026-10-22: a link that goes silent -- a
 * suspended phone, a tunnel peer that left without a close frame, a NAT that dropped the flow -- leaves the
 * socket OPEN from this page's side. `send()` succeeds, nothing ever comes back, and no close arrives to end
 * the wait. With no deadline, that composer was stuck for good: the next Enter said "still on its way" and
 * every Enter after it said the same thing, for as long as the page was open.
 *
 * `SEND_CEILING_MS` IS "AM I STILL WAITING?" -- the whole of what one press may cost, counted from the ENTER,
 * and it is NOT a sum of the things that happen in between. The deadline above, the ping the deadline asks,
 * the repair behind it and the bytes of a pasted file going up all spend THIS number (`whatIsLeft`), and when
 * it is gone the person is told -- once, in the words that were already there (`giveUpOnSend`).
 *
 * IT USED TO BE THREE NUMBERS AND ONE OF THEM WAS A REMAINDER. `SEND_RETRY_MS` (11 000) was "4 000 + 11 000 is
 * the old ceiling, kept as a ceiling and spent differently" -- an assertion that the rest of the wait was 11 s,
 * which stopped being true the moment the ping (4 s) was inserted between the two waits. The worst case
 * Enter -> sentence was 19 000 ms while this file said 15 000. A number that is the remainder of another number
 * is not a decision, and the ceiling is now a CLOCK rather than an addition: nothing the link does can move it,
 * because it is not armed by the link.
 */
var SEND_DEADLINE_MS = 4000;
var SEND_CEILING_MS = 15000;

/**
 * WHEN THIS PRESS WAS MADE, so the ceiling above can be counted from it rather than from the frame: a message
 * carrying a pasted file spends part of the ceiling going up, and its answer is still owed inside the one
 * number. `thePressBegins` is the only writer, and the two ways a press reaches this page say it -- `send` for
 * an Enter here, `sendHeld` for a first message the page before this one handed over.
 */
var pressedAt = 0;
/** The press starts here: the ceiling runs from the person's Enter, not from the frame that follows it. */
function thePressBegins() {
  pressedAt = Date.now();
}
/**
 * HOW MUCH OF THE CEILING IS LEFT -- the ONE number a wait on this press is armed with, and the only
 * arithmetic anywhere in the send path.
 *
 * It is never negative: a press whose ceiling is already spent arms its next wait at 0, which fires at once
 * and finds nothing left to say (`sending` is the guard every clock here carries). The clamp is not a
 * courtesy -- a browser turns a negative delay into 0 anyway, and a reader told one number while the page
 * armed another would be reading a fiction.
 */
function whatIsLeft() {
  return Math.max(0, SEND_CEILING_MS - (Date.now() - pressedAt));
}

/** A request id: unique to one send, made here rather than asked of anybody. */
function newSendId() {
  return Date.now().toString(36) + "." + Math.random().toString(36).slice(2, 10);
}

/**
 * IS THIS ANSWER TO THE MESSAGE IN FLIGHT? By `id` when the server echoes one -- everything since
 * 2026-10-22 -- and by the words when it does not, which is a loombot older than the page: the edge client is
 * DEPLOYED SEPARATELY from the machine it talks to, so a page can meet a daemon that has never heard of an
 * id, and a page that refused its answers would hang on the first send.
 */
function answersOurSend(msg) {
  if (!sending) return false;
  if (typeof msg.id === "string" && msg.id !== "") return msg.id === sending.id;
  return msg.text === sending.text;
}

/**
 * THE COMPOSER IS DISABLED WHILE A MESSAGE IS IN FLIGHT, AND KEEPS ITS TEXT (2026-10-22).
 *
 * Asked for in Xiaohu's own words: "the input not be CLEARED before the message has finished sending --
 * just DISABLE it until then", and the sentence this page used to print instead ("your last message is
 * still on its way to the machine") was never asked for and is gone with it.
 *
 * Disabling the BOX is the whole of the refusal, and it is exact: Enter is this page's only send control
 * (there is deliberately no button, `shared/web_page_html.ts`), and a disabled textarea receives no keydown
 * at all -- so a second message cannot be typed, let alone sent, for as long as one is in flight, with
 * nothing said about the network. In flight and nothing else: this is not the turn's busy state (`busy`
 * in the server's frames, which lasts as long as the agent is thinking), it is the round trip of one send.
 *
 * THE CARET HAS TO BE PUT BACK BY HAND, AND FOCUS ALONE IS NOT ENOUGH. A browser BLURS an element the moment
 * it is disabled, so a composer that were merely re-enabled would need a click before it took a keystroke --
 * which is a worse bug than the one being fixed, and invisible in a test that only reads `disabled`. And
 * `focus()` puts the caret at the END of the box, so a person who had edited the middle of a long message
 * while it was still theirs to edit would come back to a caret in the wrong place: the selection is kept with
 * the focus and put back with it. Focus is restored only where it actually was, so nothing here steals it from
 * a menu someone is reading.
 */
var composerBusy = false;
var composerHadFocus = false;
var composerCaret = null;
function setComposerBusy(b) {
  if (b === composerBusy) return;
  if (b) {
    composerHadFocus = document.activeElement === inp;
    composerCaret = composerHadFocus ? [inp.selectionStart, inp.selectionEnd] : null;
  }
  composerBusy = b;
  inp.disabled = b;
  if (!b && composerHadFocus) {
    composerHadFocus = false;
    // UNLESS SOMETHING ELSE HAS THE CARET NOW: an ack slow enough to be worth waiting for is also slow
    // enough for the person to have opened the session's ⋯ menu, and pulling the caret out of it would be
    // its own bug. Body (or nothing) is where the browser leaves it when it blurs a control itself.
    var now = document.activeElement;
    if (!now || now === document.body || now === inp) {
      inp.focus();
      if (composerCaret) {
        try {
          inp.setSelectionRange(composerCaret[0], composerCaret[1]);
        } catch { /* a value that got shorter: the end is where the browser leaves it */ }
      }
    }
    composerCaret = null;
  }
}

/**
 * THE TWO CLOCKS OF ONE PRESS, AND NEITHER ARMS THE OTHER (cards t20261028-032448-c1de and
 * t20261028-235452-8112).
 *
 * `armTheDeadline` IS THE SEND'S OWN WAIT ON THE WIRE: `SEND_DEADLINE_MS` of silence, and then the page asks
 * what is wrong. It is spent ONCE -- the repair it may lead to is its act, not a second deadline -- and it is
 * armed when the frame reaches the socket, because until then there is nothing on the wire to wait for.
 *
 * `armTheCeiling` IS THE PERSON'S: `whatIsLeft()`, and the press is over. IT IS ARMED HERE, BESIDE THE
 * DEADLINE, and by nothing else -- not by the deadline's callback, not by the probe's, not by the repair.
 * That is the whole of the finding: while the second wait was armed INSIDE `probeLink`'s callback the ceiling
 * was a sum of everything in front of it (4 000 + 4 000 + 11 000 = 19 000, against a comment that said
 * 15 000), and a probe that never called back armed nothing at all -- a composer that waited for ever, which
 * is the one thing this file never does.
 *
 * WHAT THE DEADLINE DOES WITH THE REST OF IT, in the order the card asks for:
 *
 *   1. ASK THE ONE PREDICATE (`platform.linkIsDead` -> `client/platform.relay.js` `linkDead`), the same one
 *      `resumeStep` asks. No link at all and nothing dialling: it is dead, and there is nothing to ask.
 *   2. OTHERWISE ASK THE LINK ITSELF (`platform.probeLink`: one ping, four seconds, spent out of the same
 *      ceiling). Two answers, two acts: alive -> the machine is the slow one, NOTHING is re-sent and the
 *      ceiling is what is left; nothing -> the link is dead by the same predicate, with the evidence the page
 *      could not make itself.
 *   3. A DEAD LINK IS REPAIRED AND THE SAME MESSAGE IS RE-SENT, ONCE (`retryTheSend` below).
 *   4. THE CEILING RUNS OUT and only then is the person told, in the words that were already there.
 *
 * THE ID IS THE GUARD AND IT DOES NOT CHANGE. Every attempt at one message carries the id the first attempt
 * used, so `answersOurSend` still has one question to answer, and a callback that fires late does nothing
 * unless its id is still the one in flight -- which is why there is no `clearTimeout` to forget.
 */
function armTheDeadline(id) {
  setTimeout(function () {
    if (!sending || sending.id !== id) return;
    sendTimedOut(id);
  }, SEND_DEADLINE_MS);
}
function armTheCeiling(id) {
  setTimeout(function () {
    if (!sending || sending.id !== id) return;
    giveUpOnSend();
  }, whatIsLeft());
}

/**
 * THE SEND IS OVER, UNSUCCESSFULLY, IN THE ONE SENTENCE THE PAGE HAS ALWAYS USED -- and the sentence is true
 * of the state, which it was not (card t20261028-195314-f5bf, finding R2).
 *
 * "Your message is still in the box" was said over a frame that was ALSO still in `pending`, waiting for the
 * next open. The link came back, the machine got the message the page had just said it had not sent, and the
 * person's next Enter was a second message with a new id -- two routes to the duplicate in one sentence.
 *
 * SO THE FRAME IS TAKEN OUT OF THE QUEUE FIRST: after this the composer and the draft are the whole of what
 * is left of the message, and `pending` holds nothing of ours. A person who presses Enter now sends it once.
 */
function giveUpOnSend() {
  const held = sending;
  // THE QUEUE COPY GOES FIRST, and the reason it goes is not the sentence below: a frame that never left the
  // page must not be carried off by the next `onOpen` behind the person's back. A frame that DID leave is not
  // in here, so nothing here can recall it -- which is exactly why the sentence has to be able to come back.
  if (held) {
    const at = pending.indexOf(held.wire);
    if (at >= 0) pending.splice(at, 1);
  }
  sending = null;
  // THE ANSWER MAY ALREADY BE ON SCREEN: the machine's own copy of these words in the transcript is a receipt
  // too (`theMachineHasIt`), and a page that has one has had its message arrive. Nothing is said, and the
  // composer is handed back empty -- what `sent` would have done.
  if (theMachineHasIt(held)) {
    theMessageIsTaken(held);
    return;
  }
  // NOTHING ON SCREEN: the send is kept, and it is kept ONLY so that this sentence can be taken back later.
  gaveUp = held;
  setComposerBusy(false);
  saveDraft();
  say("no answer from the machine -- your message is still in the box, and Enter sends it again");
}

/**
 * ═══ THE SENTENCE MUST BE ABLE TO COME BACK (2026-11-07) ═══
 *
 * THE REPORT, with a screenshot: the message IS in the transcript, and the line beside the box still says "no
 * answer from the machine -- your message is still in the box, and Enter sends it again", under a status row
 * reading `running · 2 agents · ctx 344k/600k`. Intermittent: only when the link is slow, and the message is
 * delivered anyway.
 *
 * THE PAGE HAD TWO WAYS TO LEARN THAT A SEND LANDED AND ACCEPTED ONE. `answersOurSend` takes the machine's
 * `{"type":"sent", id}` -- and only while `sending` still holds that press: `if (!sending) return false;`. The
 * other proof, the machine's own copy of the words in `msg.items` / `msg.queued`, was DRAWN and never read as
 * an answer to anything: nothing in the state handler looked at `sending` at all. So a send whose ack was lost
 * -- the ack is written to the ONE socket the frame arrived on (`loombot/routes.ts`), while the transcript is
 * pushed to every socket of the session on a 250 ms loop -- left the page holding an id no arriving frame
 * could match, and the ceiling then said a thing the transcript beside it contradicted. The ack is also lost
 * outright when the page swaps its own exchange (`replaceSocket`): the close that swap causes is delivered to
 * nobody, so the one place that re-sends a frame that has left never ran.
 *
 * SO THE TRANSCRIPT IS READ AS A RECEIPT, WITH A COUNT AND NOT A SEARCH. `copiesInTranscript` counts the
 * transcript's entries that are YOUR OWN (`kind: "you"`) and say exactly these words; the press records that
 * count as `had` (`sendFrame`), and a send has arrived when the count is HIGHER than it was.
 *
 * WHY A COUNT: two identical messages in a row are ordinary ("ok", "ok"), and a search for the words would
 * find the FIRST one and call a send that really failed a success. The count cannot: it moves only when the
 * machine's own copy of these words appears one more time, and a transcript only ever grows (the renderer's
 * own note above the queued items). Nor can it fire on an EDIT of the box: the box is disabled while a send
 * is in flight, and after a give-up the words are cleared only when they are still the ones that were sent.
 *
 * THE ONE CASE THIS CANNOT TELL APART, said rather than pretended away: TWO TABS ON ONE SESSION, the same
 * words, in the same moment. An entry carries no id and no client tag (`loombot/web_items.ts` `WebItem` is
 * `kind` and `blocks`, and nothing about the send that made it), so tab A's arrival is indistinguishable from
 * tab B's own. The failure direction is the safe one -- the sentence goes, and the words ARE in the transcript,
 * once, from one of the two presses -- and closing it properly means carrying a send id on the item, which is
 * a protocol change this fix deliberately does not make.
 *
 * AND IT IS NOT A THIRD CLOCK, NOR A LONGER ONE: nothing here re-sends, re-dials, or moves
 * `SEND_DEADLINE_MS` / `SEND_CEILING_MS`. It only makes a sentence about the past falsifiable by evidence the
 * page already had.
 */
/** How many of the transcript's own entries say exactly these words. */
function copiesInTranscript(text) {
  var n = 0;
  for (var i = 0; i < shownNow.length; i++) {
    var it = shownNow[i];
    if (!it || it.kind !== "you") continue;
    var blocks = it.blocks || [];
    for (var j = 0; j < blocks.length; j++) {
      if (blocks[j].kind === "text" && String(blocks[j].text || "").trim() === text) {
        n++;
        break;
      }
    }
  }
  return n;
}
/**
 * IS THIS MESSAGE IN THE TRANSCRIPT? The question both retraction points ask, and it is asked of the COUNT the
 * press recorded rather than of a search -- the section above says why that is the difference.
 */
function theMachineHasIt(held) {
  return held !== null && held !== undefined && typeof held.had === "number" &&
    copiesInTranscript(held.text) > held.had;
}
/**
 * THE MESSAGE HAS LEFT THE COMPOSER -- ONE set of acts, for the machine's `sent` and for an arrival this page
 * only learned about after it had given up. What it must NOT do is take a composer a LATER press owns: an
 * answer about an earlier message that arrives while a newer one is in flight clears the sentence and nothing
 * else.
 */
function theMessageIsTaken(held) {
  if (!held) return;
  var later = sending !== null;
  if (!later) {
    // THE MESSAGE LEAVES, AN EDIT AFTERWARDS DOES NOT: the words stay in the box while this is in flight, so
    // the person may well have typed over them, and that typing is not this message's to erase.
    if (inp.value.trim() === held.text) inp.value = "";
    // AND ONLY THE CHIPS THAT WENT, on the same ground: one pasted while the message was in flight is not part
    // of it. THEIR BYTES GO NOW TOO: the machine holds the picture in the transcript, so a copy here would be
    // the draft keeping a message that has already gone (takenChips, client/draft.js).
    var went = takenChips(chips, held.uploads || []);
    chips = chips.filter(function (c) {
      return went.indexOf(c) < 0;
    });
    forgetBytes(went);
    setComposerBusy(false);
    saveChips();
    drawChips();
  }
  gaveUp = null;
  say("");
  // The stored copy goes NOW, because the message has gone: otherwise the next load of this session would
  // restore a message already on its way to the agent.
  if (!later) {
    saveDraft();
    autoGrow();
  }
}
/**
 * TAKE THE SENTENCE BACK, BY EITHER RECEIPT: the id when the machine echoes one (the exact correlation a
 * `sent` frame carries, and the one that cannot be confused with another press), or the transcript's own
 * count when it does not. Answers whether it had something to retract, which is what makes a late, unanswered
 * `sent` cheap.
 */
function retractTheNotice(ack) {
  var held = gaveUp;
  if (!held) return false;
  var named = ack !== null && ack !== undefined &&
    (typeof ack.id === "string" && ack.id !== "" ? ack.id === held.id : ack.text === held.text);
  if (!named && !theMachineHasIt(held)) return false;
  theMessageIsTaken(held);
  return true;
}

/**
 * THE DEADLINE RAN OUT, SO THE PAGE ASKS WHAT IS WRONG -- the ONE predicate plus, when the answer is not
 * obvious, the one ping (`client/platform.relay.js` `probeLink`).
 *
 * NOTHING HERE ARMS ANYTHING, and that is the difference the ceiling made: whatever the link answers, the
 * press's ceiling is already running and it is what ends the press. What this function decides is what the
 * page DOES with the rest of the ceiling -- repair a dead link and hand it this message, or (a link that
 * answered) leave a busy machine alone, because the machine that is about to take the message does not need a
 * second copy of it.
 */
function sendTimedOut(id) {
  if (platform.linkIsDead(false)) return retryTheSend();
  platform.probeLink(function (alive) {
    // THE ANSWER MAY ARRIVE AFTER THE MESSAGE HAS BEEN TAKEN, OR AFTER THE CEILING HAS SPOKEN: the id is the
    // guard, and it is the same one the clocks use.
    if (!sending || sending.id !== id) return;
    if (alive === true) return;
    // THE SAME PREDICATE, now with the evidence the page could not make itself. A dial that started while
    // the ping was out is "not dead" and its own deadline owns what happens next.
    if (platform.linkIsDead(true)) return retryTheSend();
  });
}

/**
 * THE LINK IS DEAD: PUT IT BACK, AND HAND THE SAME MESSAGE TO THE SOCKET THAT COMES BACK.
 *
 * THE SAME ACT AS A CLOSE (`putTheFrameBack`), which is the point: the close and the deadline are two events
 * and ONE recovery rule. A frame that had LEFT cannot be answered by the socket it left, so it goes out again
 * under the SAME id, with the SAME words and the SAME chips, because the ack this page is waiting for is one
 * ack. A frame still in `pending` never left, so `onOpen` is already carrying it and this does nothing.
 *
 * ONCE, GUARDED BY THE CLOCK AND NOT BY A FLAG: one press arms one deadline, one deadline asks once, and this
 * is that ask's act -- so there is no `retried` field for a second clock to have to remember, and nothing can
 * arm a second repair.
 *
 * `platform.relinkNow()` IS THE RESUME PATH'S OWN REPAIR (`client/platform.relay.js` `repairTheLink`): it
 * tears down the socket the dead link still holds and dials. Nothing is said to the person at any point on
 * this path; what they see is their message arriving, once.
 */
function retryTheSend() {
  const held = sending;
  if (!held) return;
  platform.relinkNow();
  putTheFrameBack(held);
}
function uploadUrl(id) {
  // **A CHIP'S OWN BYTES ARE UNDER THE ROW THAT OWNS THEM, and on a picker that row is not this page**
  // (2026-10-22, card t20261022-043219-09eb): `contentBase()` on `/client/` is `/client`, so a chip drawn
  // from its id asked the edge for `/client/upload/<id>`. Every chip on a session page keeps exactly the
  // address it always had.
  var held = HERE === "new" ? heldRow() : null;
  var base = held === null ? contentBase() : platform.sessionAddress(held.id);
  return base + "/upload" + (id ? "/" + encodeURIComponent(id) : "");
}

/**
 * A LINE FOR US AND NOT FOR THE PAGE: the branch a failure came from, where a support call reads it. The same rule
 * as `reasonLine` in `client/platform.relay.js` - a code a customer cannot act on does not go on the line they
 * read, and a page with no console is a page that must not fail.
 */
function sayInTheConsole(line) {
  try {
    console.info("[loom] " + line);
  } catch { /* a page with no console must not fail */ }
}
/**
 * WHAT A PERSON IS TOLD WHEN THE UPLOAD'S ANSWER IS NOT A REFUSAL THIS PAGE CAN READ (card
 * t20261027-042210-28cd).
 *
 * THE ANSWER IS READ BEFORE IT IS JUDGED, and that is the whole of this function. The answer used to be
 * read as JSON and nothing else, so a TEXT answer was thrown away entire and the one sentence the page had
 * left - "did not get a readable answer from the machine" - was true about the page and mute about the
 * machine. The answer this card is about is the guard's `401 text/plain`, and it NAMES its own reason
 * ("Open /pairing in a browser and type the six-digit code loombot printed in its terminal"): the first line
 * says which branch answered, and it is the machine's own words, so it stays on the line a person reads. The
 * STATUS and the branch word do not - they go to the console (`sayInTheConsole`).
 *
 * `said` is empty when the answer WAS JSON and simply refused without an `error` of its own - a JSON body
 * quoted back at a person is punctuation, and there is nothing in it to read.
 */
function unreadableAnswer(name, status, said) {
  var first = String(said || "").replace(/\s+/g, " ").trim().slice(0, 160);
  // THE STATUS AND THE BRANCH CODE ARE OURS, NOT A PERSON'S (owner, 2026-11-24): `(why=upload-answer)` and
  // `(HTTP 502)` were plumbing on the line a customer reads - the same rule that keeps a route, a method and a
  // status number off it. Both go to the console; the machine's own first line stays.
  sayInTheConsole("upload answer unreadable " + name + " status=" + (status || 0));
  return name + " did not get a readable answer from the machine" +
    (first ? " -- " + first : "") +
    " -- press send again";
}

/**
 * ONE UPLOAD, WITH A 401 ANSWERED BY SIGNING THIS BROWSER IN AGAIN (card t20261027-042210-28cd).
 *
 * THE ONE REQUEST THIS PAGE MAKES THAT DID NOT FOLLOW THE PAGE'S OWN RULE. `panel.js` `authedFetch` is "the
 * one place a page's requests leave through", and its whole content is: a 401 is not a refusal, it is a
 * session that has run out - sign this device in again with the key in IndexedDB, then ask ONCE more,
 * because the guard runs ahead of every route and a request that came back 401 never reached one. The
 * upload goes out through `platform.machineFetch` instead (it must: both homes rewrite its path), so it was
 * the ONE request that failed where every other request quietly recovered.
 *
 * MEASURED AGAINST A REAL LOOMBOT (2026-10-27, the card above): the same POST to `/a/<id>/upload` answers 200
 * with a fresh cookie and `401 text/plain` with a stale one, and no file is staged - while the composer said
 * "did not get a readable answer from the machine (why=upload-answer)" about bytes the machine never
 * looked at. THE STATE IS NOT EXOTIC: a session's expiry is ABSOLUTE fifteen minutes (`sessions.ts`
 * `SESSION_TTL_MS`, and `verify` never extends it) and the session table lives in memory, so every loombot
 * restart puts every open page in it. A page that is being touched recovers within its own tick; on a phone
 * that has been away, the press after unlocking is the FIRST request out - which made it the press that
 * failed.
 *
 * ASKING AGAIN IS NOT A REPLAY: a 401 never reached a route, so nothing was stored, and the chip keeps the
 * same bytes whichever attempt stages them.
 *
 * A RENEWAL THAT FAILS DOES NOT LEAVE THE PAGE, which is the one difference from `authedFetch`: a send is in
 * flight, and a navigation would throw away the words in the box. The 401 is handed back instead, and what
 * the person reads is the machine's own sentence (see `unreadableAnswer`).
 */
async function uploadFetch(url, init) {
  var res = await platform.machineFetch(url, init);
  if (!res || res.status !== 401) return res;
  var back = null;
  try {
    back = await platform.renew();
  } catch {
    back = null;
  }
  if (!back || back.ok !== true) return res;
  return await platform.machineFetch(url, init);
}

/**
 * THE UPLOADS ONE MESSAGE NEEDS, MADE NOW: one POST per chip, in the order they are shown, and each answers
 * with the id the machine will look for when the frame arrives.
 *
 * THROWS WITH THE MACHINE'S OWN SENTENCE, which is what "the refusal words moved to the send" means: not an
 * image, past the provider's cap, past --max-inline-imgs -- all of them fail here, on the way to the machine,
 * and the caller puts the chips back and says it. The size and the type can only be checked there: there is no
 * server at a paste to ask.
 *
 * THE ID IS KEPT ON THE CHIP AND NOT IN THE DRAFT (`chipRecord`): it names a staged file on the machine, and it
 * means something only between this upload and the answer that takes it. Keeping it on the chip is what makes
 * "send again" after a failure reuse what was already uploaded instead of staging the same bytes twice.
 *
 * A CHIP FROM BEFORE THIS CHANGE ALREADY HAS ITS ID (a pointer) and is not uploaded again.
 */
async function uploadChips(list, to) {
  var ids = [];
  for (var i = 0; i < list.length; i++) {
    var c = list[i];
    // AN ID MEANS THESE BYTES ARE ALREADY STAGED ON THE MACHINE: a chip sent once and refused has one, and so
    // does one handed over from the new-session page (`handOver`). Uploading again would stage the same file
    // twice and leave the first copy named by nothing.
    if (typeof c.id === "string") {
      ids.push(c.id);
      continue;
    }
    // The name travels percent-encoded: a header is bytes, and a filename with an accent would make fetch throw.
    //
    // **THE URL COMES FROM THE SESSION'S OWN ADDRESS, NOT FROM THIS PAGE'S MOUNT** (2026-10-22, card
    // t20261022-043219-09eb). `uploadUrl()` is `contentBase() + "/upload"`, which is right on a session page
    // and WRONG on a picker: the edge's picker is `/client/`, so the POST went to `/client/upload` and the
    // machine answered 404 — "the machine would not take <file>" about a file it never saw — and on the
    // machine's picker the mount is `""`, which builds `/upload`. `platform.sessionAddress` is the one
    // spelling of a session that each home maps to its own address (`/session/<id>` on the machine,
    // `/server/<id>/session/<id>` at the edge). ONE WORD ON BOTH SIDES since 2026-11-16, so `machinePath` only
    // drops the mount now and rewrites nothing.
    var r;
    try {
      r = await uploadFetch(
        to ? platform.sessionAddress(to) + "/upload" : uploadUrl(),
        {
          method: "POST",
          body: c.blob,
          headers: { "x-loom-name": encodeURIComponent(c.name) },
        },
      );
    } catch (e) {
      // **THE FILE THAT NEVER REACHED THE MACHINE IS SAID SO** (2026-10-25, card t20261025-064420-a7dd).
      // A fetch that threw surfaced the browser's own words ("Failed to fetch") as the whole refusal --
      // true, and nameless: nothing said WHICH attachment, or that this is the link and not the machine's
      // verdict on the file.
      // AND THE BRANCH CODE IS OURS, NOT THE PERSON'S (owner, 2026-11-24): `(why=upload-link)` was a token nobody
      // can act on, so it names the branch in the console instead - the file, the words, and the press are what a
      // person is given.
      sayInTheConsole("attachment did not reach the machine " + c.name + " why=upload-link");
      throw new Error(
        c.name + " did not reach the machine -- " + (e && e.message ? e.message : e),
      );
    }
    // THE ANSWER IS READ ONCE, AND READ BOTH WAYS (card t20261027-042210-28cd): the body is TEXT off the
    // wire, so it is taken as text and then parsed - `json()` on the response consumed the body and threw
    // the words away, which is how the guard's own 401 came out as "no readable answer".
    var said = "";
    try {
      said = await r.text();
    } catch {
      said = "";
    }
    var j = null;
    try {
      j = JSON.parse(said);
    } catch {
      j = null;
    }
    if (!j || j.ok !== true) {
      // THE MACHINE'S REFUSAL IS THE SENTENCE, when it is one this page can read. When it is NOT -- a 500
      // the route did not word, an edge's error page, an older machine's text 404, and the guard's 401 --
      // this page used to say "the machine would not take <file>", which reads as a verdict on a file the
      // machine may never have refused. What is KNOWN is that the exchange failed and the message did not
      // go: say that, name the branch, quote what the machine did say, and leave the chip where it is for
      // the next press.
      throw new Error(
        (j && j.error) || unreadableAnswer(c.name, r.status, j === null ? said : ""),
      );
    }
    c.id = j.id;
    if (j.kind) c.kind = j.kind;
    if (typeof j.name === "string" && j.name) c.name = j.name;
    ids.push(j.id);
  }
  return ids;
}

/**
 * THE WAIT FOR THE UPLOADS, BOUNDED BY THE PRESS'S CEILING AND NOT BY A CONSTANT OF ITS OWN.
 *
 * The bytes are not the ack: a paste can legitimately take seconds to go up (an image over a phone
 * connection), and nothing can be concluded from a slow upload the way a dead link is concluded from a send
 * nobody answered. What it has is the press's own ceiling -- `whatIsLeft()` of it, because the upload is the
 * phase that spends the first part -- and, when that is gone, its own sentence ("no answer from the machine
 * while the files went up"), which is what a slow upload actually is. A message whose bytes arrive with a
 * quarter of a second of ceiling left is a message whose answer gets a quarter of a second: that is the cost
 * of one number instead of two, and it is stated where the ceiling is (`SEND_CEILING_MS`).
 *
 * It bounds the WAIT and not the bytes -- the request that was given up on may still land, which is why an id
 * already minted is kept on its chip and the next press reuses it rather than staging the file a second time.
 */
function withDeadline(promise) {
  return new Promise(function (resolve, reject) {
    var timer = setTimeout(function () {
      reject(new Error("no answer from the machine while the files went up"));
    }, whatIsLeft());
    promise.then(function (v) {
      clearTimeout(timer);
      resolve(v);
    }, function (e) {
      clearTimeout(timer);
      reject(e);
    });
  });
}
// A refusal is WORDS IN THE COMPOSER, not a console line: the person pasting is the one who has to act.
function say(text) {
  if (!composerMsg) return;
  composerMsg.textContent = text;
  composerMsg.hidden = !text;
  syncBarSpace();
}
// THE LIST, NOT THE BYTES: what a chip needs to be drawn again is a key and two words, and the bytes are in
// IndexedDB under that key (client/draft.js). A POINTER IS NEVER WRITTEN HERE - an id names a file on the
// machine, and a draft holding one is exactly the fault this change removes.
function saveChips() {
  try {
    var kept = chips.map(chipRecord).filter(function (r) {
      return r.key !== undefined || r.id !== undefined;
    });
    if (kept.length) localStorage.setItem(CHIPS, JSON.stringify(kept));
    else localStorage.removeItem(CHIPS);
  } catch { /* no localStorage (private mode, quota, corrupt value): the page works without it */ }
}

/**
 * THE OBJECT URL FOR ONE CHIP'S BYTES, MADE ONCE. drawChips rebuilds every element on every change (a chip
 * added, one removed, a message sent), so an object URL made per draw would leak one per redraw until the tab
 * went away: it is kept on the chip and revoked where the chip is dropped (forgetBytes).
 *
 * A BROWSER THAT WILL NOT MAKE ONE leaves the chip with no picture rather than an exception: the name is still
 * there, and the send is unaffected - it is the BYTES that are the attachment, not the thumbnail.
 */
function chipUrl(c) {
  if (!c.url) {
    try {
      c.url = URL.createObjectURL(c.blob);
    } catch {
      c.url = "";
    }
  }
  return c.url;
}

/** A CHIP'S BYTES ARE NOBODY'S NOW: the object URL goes, and so does the record in IndexedDB. */
function forgetBytes(list) {
  list.forEach(function (c) {
    if (c.url) {
      try {
        URL.revokeObjectURL(c.url);
      } catch { /* whatever is still holding it keeps it */ }
      c.url = "";
    }
    if (c.key) {
      delBlob(c.key).catch(function () {
        /* a record that will not go is a record nothing refers to any more */
      });
    }
  });
}
function drawChips() {
  if (!chipsEl) return;
  while (chipsEl.children.length) chipsEl.removeChild(chipsEl.children[0]);
  chips.forEach(function (c, i) {
    var el = document.createElement("span");
    el.className = "chip";
    el.title = c.name;
    if (c.kind === "image") {
      var img = document.createElement("img");
      img.alt = c.name;
      // TWO DIFFERENT FAILURES, SAID DIFFERENTLY. Nothing here is a 404 any more: a pointer is fetched inside
      // the page (platform.assetUrl answers data:, never the machine's path, since 93c56c2), and a blob is
      // local bytes, so the element's own `error` is what fires and what it means depends on what it was given.
      img.onerror = function () {
        el.className = "chip gone";
        el.title = c.blob
          // THE BROWSER WILL NOT DECODE THESE BYTES (a .png that is not one - the paste had no server to ask).
          // The machine still has the last word at the send, and its refusal is the sentence a person sees then.
          ? c.name + " will not open in this browser; the machine reads it when you send"
          // A CHIP FROM BEFORE THIS CHANGE: a pointer whose upload is gone with the run it was pasted into.
          // Remove it rather than send it and be refused.
          : c.name + " is gone: remove it and paste it again";
      };
      if (c.blob) {
        // **THE THUMBNAIL IS THIS BROWSER'S OWN BYTES**: an object URL of the blob the draft holds, so there is
        // no request at all - measured (test/browser-test/upload_local.ts): after a refresh, 400x300 drawn and
        // zero requests naming /upload.
        var mine = chipUrl(c);
        if (mine) img.src = mine;
      } else if (c.id) {
        // AND A CHIP PASTED BEFORE THIS CHANGE IS STILL A POINTER, drawn the way every chip used to be: the
        // machine's bytes by their id, down the tunnel at the edge and off the machine at home.
        platform.assetUrl(uploadUrl(c.id)).then(function (u) {
          img.src = u;
        });
      } else {
        el.className = "chip gone";
        el.title = c.name + " is gone: remove it and paste it again";
      }
      el.appendChild(img);
    } else {
      var k = document.createElement("span");
      k.className = "chipkind";
      // THE KIND IS THE BYTES' OWN (client/draft.js looksOf), and anything this page cannot name is still a
      // file somebody pasted: the machine is the one that says no, at the send.
      k.textContent = c.kind === "pdf" ? "PDF" : "FILE";
      el.appendChild(k);
    }
    var nm = document.createElement("span");
    nm.className = "chipname";
    nm.textContent = c.name;
    el.appendChild(nm);
    var x = document.createElement("button");
    x.className = "chipx";
    x.textContent = "×";
    x.title = "remove " + c.name;
    x.onclick = function () {
      // A REMOVED CHIP'S BYTES GO WITH IT: a draft that keeps megabytes nobody can reach is a browser asked to
      // hold something no message will ever name, which is the same fault as the file left on the machine.
      forgetBytes(chips.splice(i, 1));
      saveChips();
      drawChips();
      say("");
    };
    el.appendChild(x);
    chipsEl.appendChild(el);
  });
  chipsEl.hidden = !chips.length;
  syncBarSpace();
}
/**
 * ONE PASTED FILE, KEPT HERE AND NOWHERE ELSE. Its first bytes are read to know how to DRAW it, its bytes go
 * into IndexedDB under a key this page mints, and the local draft records that key. NOTHING LEAVES THE
 * BROWSER: there is no request in this function, and that is the whole of what this change is for.
 *
 * IT IS ASYNC BECAUSE THE BYTES ARE, and `attaching` is what keeps the count cap honest while they land.
 */
async function attachOne(file) {
  var name = file.name || "the pasted image";
  // THE COUNT CAP IS THIS PAGE'S OWN ARITHMETIC (--max-inline-imgs, as the server reports it): it needs nobody
  // to ask, so it stays said at the paste. The SIZE and the TYPE do not - there is no server here to know
  // them - and their refusals happen at the send, in the machine's own words.
  if (chips.length + attaching >= maxImages) {
    say(
      name + " was not attached: one message carries at most " + maxImages +
        " attachments (--max-inline-imgs " + maxImages + ")",
    );
    return;
  }
  attaching++;
  var kind = "";
  try {
    kind = looksOf(new Uint8Array(await file.slice(0, 12).arrayBuffer()));
  } catch { /* a file whose own bytes will not be read is still a file somebody pasted */ }
  var key = newChipKey();
  var kept = false;
  if (typeof indexedDB !== "undefined") {
    try {
      await putBlob(key, file);
      kept = true;
    } catch (e) {
      // THE BROWSER WOULD NOT KEEP IT (its quota, a mode that forbids storage). Said here rather than found at
      // the send, where there would be nothing to send and the words would go alone.
      attaching--;
      say(name + " was not attached: this browser would not keep it (" + e + ")");
      return;
    }
  }
  attaching--;
  // `key: null` WHEN THERE IS NO INDEXEDDB (the DOM rig in tests/, a browser that forbids storage): the bytes
  // live in this page and this load only, which is enough for the message being written now, and `chipRecord`
  // does not write a record that a reload could only resurrect as nothing.
  chips.push({ key: kept ? key : null, kind: kind, name: name, blob: file });
  saveChips();
  drawChips();
}

/** A KEY FOR ONE CHIP'S BYTES: this page's own, so nothing on the machine and no other tab can collide. */
function newChipKey() {
  try {
    return crypto.randomUUID();
  } catch {
    return newSendId() + "." + Date.now().toString(36);
  }
}
// Files, from a paste or a drop. A clipboard with no file in it is an ordinary text paste, left alone.
function filesOf(dt) {
  var out = [];
  if (!dt) return out;
  var i;
  if (dt.files && dt.files.length) {
    for (i = 0; i < dt.files.length; i++) out.push(dt.files[i]);
    return out;
  }
  if (dt.items) {
    for (i = 0; i < dt.items.length; i++) {
      var f = dt.items[i].kind === "file" ? dt.items[i].getAsFile() : null;
      if (f) out.push(f);
    }
  }
  return out;
}
function attachFrom(e, dt) {
  var files = filesOf(dt);
  if (!files.length) return;
  e.preventDefault();
  // A NEW paste clears the last refusal; a success in it does not, so a refusal in the same paste (the one
  // past the cap, or a browser that will not keep the bytes) stays said while its siblings are stored.
  say("");
  for (var i = 0; i < files.length; i++) attachOne(files[i]);
}
inp.onpaste = function (e) {
  attachFrom(e, e.clipboardData);
};
if (bar) {
  // Without preventDefault on dragover the browser never fires drop -- it navigates to the file instead.
  bar.ondragover = function (e) {
    if (e.dataTransfer && Array.prototype.indexOf.call(e.dataTransfer.types || [], "Files") >= 0) {
      e.preventDefault();
    }
  };
  bar.ondrop = function (e) {
    attachFrom(e, e.dataTransfer);
  };
}
/**
 * THE DRAFT'S PICTURES COME BACK AS BYTES. The LIST is in localStorage beside the words; the BYTES are in
 * IndexedDB under the keys it names; they are joined here, and a record whose bytes are gone is DROPPED - a
 * chip that could only fail is worse than no chip, because there would be nothing to draw and nothing to send.
 *
 * A RECORD WITH AN ID AND NO KEY IS A CHIP PASTED BEFORE THIS CHANGE (or one handed over from the new-session
 * page, which can upload but cannot carry them): it is a POINTER, drawn and sent by its id, which is what every
 * chip used to be. `chipsLoading` is false only once this has finished, because a send before then would carry
 * the words alone and leave its pictures behind.
 */
async function loadChips() {
  var saved = [];
  try {
    saved = JSON.parse(localStorage.getItem(CHIPS) || "[]");
  } catch { /* no localStorage (private mode, quota, corrupt value): the page works without it */ }
  if (!Array.isArray(saved)) saved = [];
  var back = [];
  for (var i = 0; i < saved.length; i++) {
    var rec = saved[i];
    if (!loadable(rec)) continue;
    if (typeof rec.key !== "string") {
      back.push({ id: rec.id, kind: rec.kind, name: rec.name });
      continue;
    }
    var blob = null;
    try {
      blob = await getBlob(rec.key);
    } catch {
      blob = null;
    }
    if (blob) back.push({ key: rec.key, kind: rec.kind, name: rec.name, blob: blob });
  }
  chips = back;
  chipsLoading = false;
  saveChips();
  drawChips();
}
loadChips();
/**
 * **A FIRST MESSAGE ON THE NEW-SESSION PAGE IS A REQUEST, NOT A FRAME -- AND UNTIL 2026-10-19 IT WAS A FRAME.**
 *
 * A page with no session in it is what the RELAY CLIENT serves at /client/ and at its own root (the edge
 * 307s / to /client/), so `HERE` is "new" and the socket this page holds is the edge's CLIENT socket, not
 * a conversation's. Measured in a real browser on the deployed client: the box was CLEARED, the frame left
 * on an open socket, and nothing came back -- no session in loombot's scope, no row in the sidebar, no error
 * and no navigation. The words were gone and nothing on the screen disagreed.
 *
 * WHO DROPS IT, exactly: the frame goes out through `wsSend` (below) and arrives at `loombot/routes.ts`
 * `CLIENT_WS`, whose handler is `socket.onmessage = () => {}` -- that socket takes no message at all by
 * design ("a client's ACTIONS are requests with an answer, carried as streams"), so it is ignored rather
 * than parsed, and nothing is sent back to say so.
 *
 * SO THE FIRST MESSAGE IS THE PICKER PAGE'S OWN REQUEST (`pages/home.js` `startSession`), which is the
 * route that creates the session and hands it the text. It goes through `authedFetch`, so on the machine
 * it is a same-origin fetch and through the edge it is a stream down the tunnel -- the transport the
 * panel's own GET /apis/sessions already uses there. The move afterwards is `platform.sessionAddress`,
 * which is `/session/<id>` on the machine and `/server/<id>/session/<id>` at the edge.
 *
 * AND THE FAILURE IS SAID OUT LOUD WHICHEVER WAY IT GOES: the box is not cleared until the session exists,
 * so a refusal, a 500, a link that is not up or a machine that cannot be reached leaves the words where
 * they are and puts the reason under the composer. Not clearing the box is what makes a lost message
 * impossible to miss -- a silent loss is the shape this replaces.
 */
var starting = false;
/**
 * **A FIRST MESSAGE IS A REQUEST, NOT A FRAME — AND WITH A PICTURE IT IS TWO STEPS AND ONE MESSAGE**
 * (2026-10-22, card t20261022-043219-09eb).
 *
 * A page with no session in it is what the RELAY CLIENT serves at `/client/` and at its own root (the edge
 * 307s `/` to `/client/`), so `HERE` is "new" and the socket this page holds is the edge's CLIENT socket, not
 * a conversation's: `wsSend` would arrive at `loombot/routes.ts` CLIENT_WS, whose handler is
 * `socket.onmessage = () => {}`. (On the machine this page does not exist at all — the picker there is
 * `client/pages/home.js` — which is why the fault could only ever be measured through the edge.)
 *
 * AND IT MUST NOT BE THE CREATION REQUEST'S TEXT EITHER, which is what this page used to do. Uploading needs
 * the session's id, the id exists only after `POST /apis/sessions` answers, and that route used to hand the
 * text to the agent BEFORE it answered — so a picture pasted here could never ride the message it was pasted
 * for. Measured on the deployed client: the words went to the agent alone, the upload went to
 * `/client/upload` and the machine answered 404, the pictures stayed in the browser, and a second press made
 * a SECOND session with the same words.
 *
 * SO THE ROW AND THE MESSAGE ARE TWO EVENTS: the route creates the row and names it and delivers nothing
 * (`loombot/routes.ts`), the pictures are uploaded under that row's own address, and the message is written
 * down (`holdFirst`) for the conversation page that is about to open — which sends it as the ORDINARY frame,
 * words and ids together, one turn, exactly like every later message. A first message with nothing attached
 * never touches any of it: one request, one turn, no added wait.
 */
async function startSession(text) {
  // ENTER TWICE IS ONE SESSION: the guard is set before the request and cleared on every way out.
  if (starting) return;
  starting = true;
  // SOMETHING ON SCREEN AT THE PRESS: a link that is not up yet answers nothing at all, and a key that
  // produces no visible change is what the silent loss looked like from the outside.
  say("starting a session...");
  // **A ROW THIS PAGE ALREADY MADE IS THE ROW THIS MESSAGE BELONGS TO**, whatever is attached to it now
  // (2026-10-22): a press that failed at the upload leaves a row holding nothing, and the next press — after a
  // file the machine would not take has been REMOVED, say — must not make a second one. So the held row puts
  // every later press on the holding path, chips or none.
  if (chips.length || heldRow() !== null) return await startWithPictures(text);
  // NOTHING TO CARRY AND NOTHING HELD: what this page has always done, unchanged down to the requests it makes
  // — one POST that creates the row and delivers it, and the page moves when it answers.
  var made = await createRow(text, false);
  if (made === null) return;
  // THE DRAFT GOES WITH THE WORDS, for the reason `pages/home.js` states: a message that is on its way must not
  // be restored as something still unsent the next time the page is opened.
  inp.value = "";
  saveDraft();
  location.href = platform.sessionAddress(made.id);
}

/**
 * ONE ROW, MADE: `POST /apis/sessions` creates it, names it from this text, and delivers nothing (the route's
 * own note says why). Every way it can fail says so under the composer and answers null, leaving the words in
 * the box — which is what makes a lost message impossible to miss.
 */
async function createRow(text, hold) {
  var res;
  try {
    res = await authedFetch("/apis/sessions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(hold ? { text: text, hold: true } : { text: text }),
    });
  } catch (e) {
    starting = false;
    say("could not start a session: " + (e && e.message ? e.message : e));
    return null;
  }
  // A 401 THAT COULD NOT BE RENEWED. `null` means the page is leaving for the door (`authedFetch`) — on the
  // machine there is one and this message goes with it, and at the edge there is no door to leave by
  // (`platform.doorUrl` is null), which is the one case with nothing else to say.
  if (res === null) {
    starting = false;
    say(
      platform.doorUrl() === null
        ? "this page has lost its link to the machine: open your loom link again"
        : "",
    );
    return null;
  }
  var r = null;
  try {
    r = await res.json();
  } catch { /* not JSON: the reason below is then the status alone */ }
  if (!r || r.ok !== true || typeof r.id !== "string") {
    starting = false;
    // THE SERVER'S OWN SENTENCE WHEN THERE IS ONE: it says why a session could not start, and the status is a
    // poor second best.
    say((r && r.reason) || ("that did not start a session (HTTP " + res.status + ")"));
    inp.focus();
    return null;
  }
  // `held` is the machine SAYING IT HELD THE MESSAGE BACK. A machine that does not say so is one that delivered
  // it (the contract before 2026-10-22), and the pictures can then only follow the way they used to.
  return { id: r.id, held: r.held === true };
}

/**
 * THE ROW, THEN THE PICTURES, THEN THE MESSAGE — and a press after a failure is the SAME message, not a
 * second session.
 *
 * THE RETRY RULE IS HERE BECAUSE OF A MEASUREMENT: on the deployed client a press that failed at the upload
 * made `20261022T193823`, and pressing again — the instinct a refusal invites — made `20261022T193826` with
 * the same words, delivered to the agent twice. So the row this page made is REMEMBERED (`loom.creating`, this
 * tab's own), and a press with the same words reuses it: no second row, no second turn. The ids of pictures
 * already uploaded stay on their chips and `uploadChips` skips a chip that has one, so a retry stages nothing
 * twice either.
 *
 * THE WORDS CAN CHANGE BETWEEN PRESSES, and then the row is dropped and another is made from the text that is
 * actually going: a row is NAMED from its request, and a name that does not match the message is worse than a
 * second row. Nothing is lost by the delete — an unsent row has no conversation.
 */
async function startWithPictures(text) {
  var held = heldRow();
  if (held !== null && held.text !== text) {
    try {
      await authedFetch("/session/" + encodeURIComponent(held.id) + "/delete", { method: "POST" });
    } catch { /* it was never spoken in, and the next row is what matters */ }
    forgetRow();
    held = null;
  }
  var made = held === null ? await createRow(text, true) : { id: held.id, held: true };
  if (made === null) return;
  var id = made.id;
  if (held === null && made.held) holdRow({ id: id, text: text });
  var ids;
  try {
    ids = await withDeadline(uploadChips(chips, id));
  } catch (e) {
    // THE ROW STAYS, AND SO DO THE WORDS AND THE PICTURES: this is the state a retry resumes from, and the row
    // is not litter — it is holding the message that could not go, and the refusal is about to be said in it.
    starting = false;
    say("not sent yet: " + (e && e.message ? e.message : e) + " -- press again");
    return;
  }
  if (!made.held) {
    // **AN OLDER MACHINE ALREADY DELIVERED THESE WORDS.** It has no idea what `hold` means, so it handed the
    // text to the agent before answering — the fault this card is about, on a deployment where the machine got
    // ahead of the page. The pictures cannot join a message that has gone, so they go where the page used to put
    // them: the composer of the session this page is moving to, where one Enter sends them. Nothing is said
    // about it here because a sentence under THIS composer dies with the page; what the person lands on — a
    // picture in the box and the words above it in the conversation — is the whole of the news.
    handOver(chips, id);
    forgetBytes(chips);
    chips = [];
    saveChips();
    drawChips();
    inp.value = "";
    saveDraft();
    autoGrow();
    location.href = platform.sessionAddress(id);
    return;
  }
  holdFirst({ text: text, uploads: ids }, id);
  forgetRow();
  // THE BYTES ARE ON THE MACHINE AND THE MESSAGE IS WRITTEN DOWN, so the draft goes: it is not unsent any
  // more, and what is left on this page must not be restored as though it were.
  forgetBytes(chips);
  chips = [];
  saveChips();
  drawChips();
  inp.value = "";
  saveDraft();
  autoGrow();
  say("");
  location.href = platform.sessionAddress(id);
}

/**
 * THE PAGE'S OWN MEMORY OF A SEND THAT HAS NOT LANDED, in `sessionStorage` because it is THIS TAB's business:
 * a draft that has not been sent is the browser's to hold (Xiaohu, 2026-10-22), and two tabs on the picker are
 * two presses, not one shared draft. It survives the move to the session page — same tab, same origin,
 * measured — which is the one property the handover needs.
 *
 * TWO RECORDS AND NO BYTES. `loom.creating` is the row this page made (its id and the words it was made from);
 * `loom.first.<id>` is the message the conversation page must send (the words and the ids of the pictures).
 * THE BYTES stay in IndexedDB until they are uploaded (`client/draft.js`) — sessionStorage cannot hold them and
 * does not need to: measured, 4 MB of string stored and 5 MB refused, and the default provider's image cap is
 * 3,750,000 bytes, which is 5,000,004 base64 characters.
 */
var ROW_KEY = "loom.creating";
var FIRST_KEY = "loom.first.";
function remember(key, value) {
  try {
    sessionStorage.setItem(key, JSON.stringify(value));
  } catch { /* no storage: the words and the pictures stay in the box */ }
}
function recall(key) {
  try {
    var raw = sessionStorage.getItem(key);
    return raw === null ? null : JSON.parse(raw);
  } catch {
    return null;
  }
}
function dropStored(key) {
  try {
    sessionStorage.removeItem(key);
  } catch { /* nothing to drop */ }
}
function heldRow() {
  var r = recall(ROW_KEY);
  return r && typeof r.id === "string" && typeof r.text === "string" ? r : null;
}
function holdRow(rec) {
  remember(ROW_KEY, rec);
}
function forgetRow() {
  dropStored(ROW_KEY);
}
/** The message the page that opens `to` must send: its words, and the ids of the pictures already uploaded. */
function holdFirst(msg, to) {
  remember(FIRST_KEY + to, msg);
}
/**
 * THE PICTURES A MESSAGE COULD NOT CARRY, handed to the session this page is moving to: their uploaded ids
 * written under THAT session's own chip key, so the page on the other side of the move restores them as chips
 * (a record with an id and no key — `client/draft.js` `loadable`), draws them from the machine, and sends them
 * with the next Enter. Their bytes are dropped here FIRST, because the machine already has them.
 *
 * IT IS ONLY FOR A MACHINE THAT DELIVERS THE TEXT ITSELF (see `startWithPictures`): one that answers `held`
 * gets `holdFirst` instead, and the pictures ride the message they were pasted for.
 */
function handOver(list, to) {
  if (!list.length) return;
  forgetBytes(list);
  var records = list.map(function (c) {
    return { id: c.id, kind: c.kind, name: c.name };
  });
  try {
    localStorage.setItem(CHIP_KEY + to, JSON.stringify(records));
  } catch { /* no localStorage: they are on the machine, and the words are in the session */ }
}

/**
 * **A FIRST MESSAGE IS SENT HERE, BY THE PAGE THAT CAN** — the record `holdFirst` left, READ AND REMOVED in
 * one call so a reconnect cannot send it twice — as ONE frame carrying the words and the ids, which is exactly
 * the frame every later message is. The socket may still be connecting: `wsSend` queues it and `onOpen` flushes
 * the queue before this is called.
 */
function sendHeld() {
  var key = FIRST_KEY + HERE;
  var held = recall(key);
  if (held === null) return;
  dropStored(key);
  if (typeof held.text !== "string" || !held.text) return;
  // THE PRESS IS THIS LINE ON THIS PAGE: the message was pressed on the page before this one, and what this
  // page can honestly count from is the moment it becomes the page that sends it.
  thePressBegins();
  var ids = Array.isArray(held.uploads) ? held.uploads : [];
  sendFrame(held.text, [], ids);
}
/**
 * **THE BYTES GO UP HERE, BECAUSE THIS IS THE MOMENT THEY BECOME A MESSAGE** (2026-10-22, card
 * t20261022-030939-c6a3). One POST per attachment, then the frame with their ids in `frame.uploads` -- the
 * same frame the machine has always taken, so nothing on its side changed.
 *
 * THE SEND STATE MACHINE IS NOT TOUCHED: one message in flight, correlated by an id this page mints, armed the
 * moment the frame reaches the socket (`sending` is set there, and that is exactly what it has always meant).
 * What is new is a phase BEFORE it, and it is bounded by the same constant for the same reason -- a link that
 * goes silent mid-upload must hand the composer back, not wedge it (`withDeadline`).
 */
function send() {
  const text = inp.value.trim();
  // An image with no words is a message too (paste a screenshot, press Enter): the input message then
  // carries its blocks alone -- no empty text part (render() in agent.ts).
  if (!text && !chips.length) return;
  if (attaching) return say("still reading the paste -- send again in a moment");
  if (chipsLoading) return say("still opening the draft -- send again in a moment");
  // NO SESSION YET: there is nothing for a `send` frame to reach (the argument is at `startSession`).
  if (HERE === "new") return startSession(text);
  // **ONE MESSAGE IN FLIGHT, AND THE COMPOSER IS DISABLED WHILE IT IS** (2026-10-22). This guard is the
  // belt to that brace: a disabled box takes no keystroke, so a second Enter cannot even arrive, and there
  // is nothing to say to a person about a control that is visibly unavailable. It stays because the send
  // path is reachable from more than a key (a chip's own press, a caller in a test) and two frames in
  // flight would each be waiting for an answer that only one of them can be about.
  if (sending || goingUp) return;
  // THE PRESS BEGINS HERE: the ceiling is counted from this line to the sentence, whatever happens in
  // between (`SEND_CEILING_MS`), so the bytes of a pasted file spend the same number the wait does.
  thePressBegins();
  // THE CHIPS THIS MESSAGE CARRIES, TAKEN NOW: one pasted while it is going up is not part of it, and the
  // answer that empties the composer must not take a picture it never saw.
  const mine = chips.slice();
  // A MESSAGE WITH NOTHING TO UPLOAD LEAVES IN THIS SAME TICK, exactly as every message did before there was
  // an upload phase: no bytes, no wait, and the words on the wire before this function returns. That is the
  // common path (typing, and Enter) and it is deliberately not made to wait for a promise it does not need.
  if (!mine.length) return sendFrame(text, mine, []);
  goingUp = true;
  // THE COMPOSER GOES UNAVAILABLE AT THE PRESS, not at the frame: the upload is part of sending now, and a
  // box that stayed live while a picture went up would take a second message against the file.
  setComposerBusy(true);
  say("");
  uploadThenSend(text, mine, HERE);
}

/**
 * THE UPLOAD PHASE OF ONE SEND, then the frame. Its failures all end the same way -- the composer back, the
 * words and the pictures where they were, and the machine's own sentence under them -- because a paste the
 * machine will not take is now discovered HERE rather than beside the paste (see this file's chips header).
 */
async function uploadThenSend(text, mine, to) {
  let ids;
  try {
    ids = await withDeadline(uploadChips(mine, to));
  } catch (e) {
    goingUp = false;
    setComposerBusy(false);
    saveChips();
    drawChips();
    say("not sent: " + (e && e.message ? e.message : e));
    return;
  }
  goingUp = false;
  sendFrame(text, mine, ids);
}

/**
 * THE FRAME ITSELF, and the state that waits for its answer -- one message in flight, correlated by the id
 * this page mints, armed the moment the bytes reach the socket. Nothing here is new: it is what `send` did
 * inline before the upload phase existed, lifted out whole so both ways into it share one body.
 */
function sendFrame(text, mine, ids) {
  // THE SEND IS BUILT FIRST AND SENT SECOND, so that the frame is made by the one function that spells one
  // (`frameFor`) and `wire` is set on the object the recovery paths will read.
  // `had` IS THE COUNT THIS PRESS IS MEASURED AGAINST (see `giveUpOnSend`): how many entries of the transcript
  // were already your own words, so an arrival can be told from a message that had been there all along.
  const held = {
    id: newSendId(),
    text: text,
    uploads: ids,
    wire: "",
    had: copiesInTranscript(text),
  };
  // EVERY send, chips or none: a refusal restores THIS message's chips, and one set only by a send with
  // chips handed a refused words-only send the pictures of an earlier message that had already gone.
  lastSent = { text: text, chips: mine };
  held.wire = wsSend(frameFor(held));
  sending = held;
  // THE COMPOSER GOES UNAVAILABLE FOR THE ROUND TRIP AND KEEPS WHAT IT HOLDS: nothing is cleared, saved or
  // redrawn from here -- the box empties on `sent` -- and the wait ends three ways, each of which hands it
  // back: `sent`, `refused`, and the press's ceiling (`armTheCeiling`).
  setComposerBusy(true);
  // THE TWO CLOCKS, ARMED TOGETHER AND RE-ARMED BY NOTHING: the deadline is this send's wait on the wire, the
  // ceiling is the person's, and the ceiling is `whatIsLeft()` because a pasted file's bytes have already
  // spent part of it (`withDeadline`).
  armTheDeadline(held.id);
  armTheCeiling(held.id);
  // Nothing is DRAWN here either: a message the agent has not read yet comes back in the server's own frame
  // as msg.queued (the state handler), never as a local copy.
  say("");
}

// READLINE KILLS in the input box: Ctrl-W kills the word before the caret, Ctrl-U the line. Asked for by
// Xiaohu 2026-09-23 — a terminal user reaches for these without thinking, and in a textarea they did
// whatever the browser does.
//
// PLATFORM, separating what was measured from what was not. macOS is the platform this was built and run
// on (Xiaohu is on macOS): there the browser binds close-tab to Cmd-W and view-source to Cmd-U, so both
// Ctrl chords are free and reach the page. On Windows and Linux, Chrome and Firefox bind Ctrl-W to
// close-tab as a RESERVED accelerator that preventDefault cannot block, and Ctrl-U to view-source, which
// is normally cancelable from the page. NEITHER was measured here — no Windows or Linux browser was run —
// so on those platforms this is unverified and the browser may well win.
// THE UNDO STACK, MEASURED — and the measurement contradicted what I was told and what I first wrote.
// Chrome 153 headless on macOS, against this very page: "inp.value = ..." and "inp.setRangeText(...)" behave
// THE SAME for undo, which is to say a killed word cannot be brought back with Cmd-Z at all. Only selecting
// the range and letting the EDITOR delete it is undoable. With text really typed (CDP Input.insertText, so
// the native stack has entries) and a control proving undo works through the same harness ("abc" + "def"
// undone back to "abc "): setRangeText left "undo me " and undo left it there; execCommand("delete") left
// "undo me " and undo restored "undo me please".
function killRange(from, to) {
  inp.selectionStart = from;
  inp.selectionEnd = to;
  // Deprecated and not replaced: nothing else edits a textarea THROUGH the editor, which is what puts the
  // change on the undo stack. If a browser refuses it — false, or gone and throwing — the plain edit still
  // has to happen: losing undo is far better than a key that silently does nothing.
  var undoable = false;
  try {
    undoable = document.execCommand("delete");
  } catch {
    undoable = false;
  }
  if (!undoable) inp.setRangeText("", from, to, "end");
  // By hand, because a PROGRAMMATIC change does not fire "oninput": neither the shrink nor the saved draft
  // would happen, so a killed word would come back on the next load. send() does the same thing for the
  // same reason. (execCommand does fire it, so on that path this is a second, harmless call.)
  edited();
}
// The whitespace immediately before the caret goes FIRST, then the word itself — readline, so "foo bar   "
// leaves "foo " and so does "foo bar".
function wordStart(v, caret) {
  var i = caret;
  while (i > 0 && /\s/.test(v.charAt(i - 1))) i--;
  while (i > 0 && !/\s/.test(v.charAt(i - 1))) i--;
  return i;
}
// The start of the CURRENT LOGICAL LINE, not of the whole box. "Line" is ambiguous here because this is a
// textarea and Shift+Enter puts real newlines in it; killing the whole buffer would destroy the earlier
// lines of a multi-line draft, and since the kill is the only thing between the draft and nothing, the
// smaller of the two readings is the honest one.
function lineStart(v, caret) {
  var nl = v.lastIndexOf(NL, caret - 1);
  return nl < 0 ? 0 : nl + 1;
}
inp.onkeydown = (e) => {
  // AN IME COMPOSITION OWNS ITS ENTER, and the rule -- with the measurement behind it -- is in ONE place
  // now (imeEnter, PANEL_JS): both composer boxes need it, and a copy here is how this page came to
  // disagree with the picker page about what Enter means.
  if (imeEnter(e)) return;
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    send();
    return;
  }
  // Case-folded so Ctrl-Shift-W kills too (the key is "W" then); Cmd and Alt are left to the browser, so
  // Cmd-W still closes the tab on macOS.
  var k = typeof e.key === "string" ? e.key.toLowerCase() : "";
  if (!e.ctrlKey || e.metaKey || e.altKey || (k !== "w" && k !== "u")) return;
  e.preventDefault();
  var v = inp.value, a = inp.selectionStart, b = inp.selectionEnd;
  // A SELECTION is what the user pointed at: kill exactly that and nothing around it.
  if (a !== b) {
    killRange(a, b);
    return;
  }
  var start = k === "w" ? wordStart(v, a) : lineStart(v, a);
  // Already at the start: do nothing at all, and in particular do not send.
  if (start < a) killRange(start, a);
};
// INTERRUPT lives in this session's ⋯ menu in the list (client/panel.js turnStopButton) since
// 2026-09-29, when the composer's stop button went to give the input its width. This page lends the panel
// its socket for it: busy is the last frame's (cleared by onClose), and the interrupt goes by sendNow, so an
// open socket or nothing. On a phone the drawer closes, so the turn you stopped is what you see; on a
// desktop the caret goes back to the composer, where the draft still is.
var turnBusy = false;
function setTurnBusy(b) {
  if (turnBusy === b) return;
  turnBusy = b;
  // **THE ITEMS ARE REBUILT, NOT THE FRAME AROUND THEM.** `drawPanel` RECONCILES: a row whose text did not change is
  // REUSED (`panelShow`/`panelScreens`), so a busy flip that changes nothing on the row leaves the open menu's items
  // exactly as they were built - a grey Interrupt in the middle of a turn, which is the bug this card's own test caught
  // (2026-11-04). `panelRedrawRow` forces that ONE row to be built again, which builds its menu again, which reads
  // `turnBusy` again.
  //
  // IT IS THE ROW WHOSE MENU IS OPEN: `panelMenuFor` is the only row that has one on screen, and this is the only
  // trigger that knows the turn just became busy (or stopped being).
  if (panelMenuFor !== null) panelRedrawRow(panelMenuFor);
}
setPanelTurn({
  busy: function () {
    return turnBusy;
  },
  stop: function () {
    sendNow({ type: "interrupt" });
    if (onPhone()) setDrawer(false);
    else inp.focus();
  },
});
// AND THE SWITCH ITSELF, for the sheet's close on a settings PLACE (card t20261024-110104-aa28): leaving the
// place has to be the same move pressing the row makes - address, socket and log, in this document. This is
// the one function that knows how, and panel.js cannot reach it from the other side of the import.
setSessionGo(switchTo);

// ==========================================================================================================
// A SESSION SWITCH IS A MOVE, NOT A LOAD (2026-10-22, card t20261021-041736-11b3).
//
// WHAT IT COST. At 390x844 over the relay, pressing a row in the sidebar measured 1,199-1,397 ms from the
// press to the rows on screen. Only ~250-350 ms of that was the document, the script and the socket's
// handshake. The rest was the round trip that fills the sidebar -- and the belief this card was filed on
// ("the first paint is server-side, the document ships with the session list") is FALSE of the edge: its
// document is 6,844 bytes, `grep -c PANEL_BOOT` is 0 and `#wslist` is empty in the bytes, so on the edge the
// rows can only ever come from that read. It IS server-side on loombot's own home, where the same switch is
// 52-111 ms because `panelBootLine` put the rows in the HTML.
//
// SO THE PAGE DOES THE THREE THINGS THAT ARE ACTUALLY NEEDED, in this order, and nothing else:
//
//   1. THE ADDRESS (pushState), so Back, a reload and a bookmark mean what they say and the row the reader
//      came from is a place they can return to.
//   2. WHAT THE DOCUMENT ALREADY HOLDS: the welcome against the log, and the current row's mark. NO SECOND
//      RENDERER AND NO RE-READ: the sidebar is not rebuilt, not emptied, not fetched again. On the edge the
//      list on screen is the only list there is and it is already correct, so a switch that blanked it to
//      refill it would have moved the wait rather than deleted it.
//   3. THE EXCHANGE, because a transcript is the one thing genuinely not in this document: it arrives over
//      the session's own socket and the id comes from the path, so a new session needs a new one. Close this
//      one, open that one -- the two lines a reconnect already runs.
//
// WHAT IS NOT DONE HERE IS AS IMPORTANT: no markup is invented (there is ONE renderer, `drawPanel`, and this
// file does not draw a row), the panel's rows are not rebuilt, and the link that carries this page (the
// relay's tunnel, or the machine's own socket) is left alone entirely -- a switch costs one exchange inside
// it, not a connection.
//
// THE REASON `7675fbe` WAS REVERTED IS ANSWERED RATHER THAN IGNORED: what made an in-place switch expensive
// then was that `HERE` was a constant read at load, and every per-session thing keyed off it there.
// `panel.js` `setHere` is that constant becoming state, and `switchTo` below is the exhaustive list of what
// is re-derived from it. Everything else in this file is per-DOCUMENT and is deliberately untouched.

/** THE SESSION A PATH NAMES, on either home, or "new" -- the same rule panel.js derives `HERE` by. */
function sessionAt(path) {
  // ONE RULE, NOT TWO: `sessionInPath` (`client/platform.shared.js`) is where `/session/<id>` and
  // `/session/<id>` are spelled and read - panel.js's `HERE` asks it too, so the two cannot disagree
  // about which path is a session's (2026-11-16: the two spellings stopped being the same length).
  var id = sessionInPath(pagePath(path));
  return id === "" ? "new" : id;
}

/**
 * THE ADDRESS A SESSION HAS ON THIS HOME, and the picker's own on the picker -- or NULL when the id names no
 * session at all (card t20261024-034422-d92f).
 *
 * `platform.sessionAddress` answers the empty string for an id that is not one, and the empty string is not
 * something to hand `history.pushState`: a relative "" is THIS page, so the history would grow an entry that
 * moved nothing, and the page would look as if it had gone somewhere. The caller's question is "is there an
 * address at all", and null is that answer. This is the guard the SWITCH is behind: a row the machine sent
 * without an id, or a path like `/session/`, reaches `switchTo` with nothing to address.
 */
function addressFor(id) {
  if (id === "new") return platform.appAddress(deviceMount());
  var address = platform.sessionAddress(id);
  return typeof address === "string" && address !== "" ? address : null;
}

/**
 * THE ONE READ A SWITCH DOES NOT REPEAT.
 *
 * `onOpen` is the catch-up protocol and it exists because a page that has just ARRIVED may have missed a
 * nudge. A page that has just changed which row is `here` has missed nothing: the list it is looking at came
 * from this same document's own socket, a nudge away only. So the open a switch caused skips that read, and
 * every other open keeps it. Without this the switch would spend the round trip it just saved.
 */
var openedBySwitch = false;
function refreshPanelUnlessSwitched() {
  if (openedBySwitch) {
    openedBySwitch = false;
    return Promise.resolve();
  }
  // THE READ IS ALSO A DOOR THE WORD COMES IN BY (card t20261107-033909-4884): a page that loads AFTER a
  // transition is told the state by its row and never by a frame - the first observation of a session is a
  // baseline, and a baseline sends nothing - so the word is redrawn from the state the read just taught it.
  return refreshPanel(HERE).then(drawWord, drawWord);
}

/**
 * THE TRANSCRIPT AND THE BAR, EMPTIED FOR THE SESSION THAT IS COMING.
 *
 * `sigs` is what the state handler diffs against, so it goes WITH the log: what is arriving is another
 * conversation, and keeping nodes is for updates WITHIN one. Nothing the page was holding in flight survives
 * either -- `pending` is flushed into the socket on every open, so a queue left behind would send one
 * session's words to another.
 */
function resetConversation() {
  // **A SWITCH IS A NEW DOCUMENT, SO THE FIRST STICK-TO-BOTTOM IS NOT CONDITIONAL** (card
  // t20261104-174810-7101). Said BEFORE the log is emptied, and it is the whole of what the arriving
  // transcript is told about itself: it is at its own edge (nobody has read it), the reader's place in the
  // transcript being removed is forgotten, and the scroll events the swap itself causes are refused until the
  // arriving rows have a height (panel.js readerNewDocument states the rule and the measured reasons).
  readerNewDocument();
  log.textContent = "";
  sigs.length = 0;
  cardSig = "";
  pending.length = 0;
  sending = null;
  lastSent = null;
  setComposerBusy(false);
  setTurnBusy(false);
  if (ctxEl) ctxEl.textContent = "";
  // THE HOVER IS CLEARED THROUGH ITS ONE WRITER, not by writing the element here: a session switch has no
  // stalled agent behind it any more, and `sayLink` is what puts the link's own counts back (2026-12-17).
  stalledTitle = "";
  sayLink();
  backoff = 1000;
  syncBarSpace();
}

/**
 * SHOW ANOTHER SESSION IN THIS DOCUMENT.
 *
 * `push` is false for a popstate, where the address is already the browser's and putting it there again would
 * grow the history with itself. The function is otherwise one path, so Back, Forward and a press cannot drift
 * into three slightly different switches.
 */
function switchTo(id, push) {
  if (id === HERE) return;
  // **A SESSION THIS PAGE HAS ALREADY BEEN REFUSED IS NOT SWITCHED TO AGAIN** (card t20261106-181205-staletab).
  // This is the line that makes the refusal cost ONE request instead of one per press: `forgetSession` has
  // already dropped the tab and the saved list, so there is nothing to arrive at, nothing to ask about, and
  // no socket to open. Said rather than thrown, and for the same reason the refusal below it is a value:
  // this runs inside a click handler.
  if (goneFromPanel(id)) {
    say(SESSION_SAID[SESSION_GONE]);
    return;
  }
  // NOTHING TO SWITCH TO IS NOT A SWITCH (card t20261024-034422-d92f). `id` comes off a path or a row, and
  // both can name nothing: `sessionAt` answers the empty string for `/session/`, and a row the machine sent without
  // an id has no address to ask for. Before this, such an id reached `sessionAddress`, which spelled it
  // `/session/undefined` - an address the machine serves as a page about a session that does not exist.
  //
  // SAID, NOT THROWN, and this is why the refusal is a VALUE: `switchTo` runs inside a click handler, where an
  // exception is a press that does nothing and says nothing. A page that cannot move says so under the
  // composer and stays exactly where it is - a half-move (new transcript, old address) is worse than a page
  // that only looks unmoved.
  var moving = addressFor(id);
  if (moving === null) {
    say("that session has no address, so there is no page to open");
    return;
  }
  // THE OUTGOING SESSION'S DRAFT IS PUT AWAY BEFORE `HERE` MOVES, because the slot is keyed by it.
  saveDraft();
  // THE ARRIVING SESSION'S FRAME, AS THIS VISIT LEFT IT: the app this document had open there, or nothing
  // at all -- and nothing is every arrival on a fresh page. Held in a local rather than in `pendingApp`
  // because `drawTabs` consumes that for whichever strip comes next, and the strip on the way through is
  // the OUTGOING one. This is memory, so there is no storage to be missing and no read to throw: the
  // visit is the only place it can come from (card t20261025-022128-31f0).
  var nextApp = visitApp[id] || null;
  // 1. THE ADDRESS.
  if (push !== false) {
    try {
      history.pushState({ loomSession: id }, "", moving);
    } catch {
      // A browser that refuses the push (a document of an opaque origin) still gets the switch: what it loses
      // address, and a half-move -- new transcript, old address -- is worse than a page that only looks moved.
      location.href = moving;
      return;
    }
  }
  // 2. WHAT THE DOCUMENT ALREADY HOLDS.
  setHere(id);
  if (welcomeEl) welcomeEl.hidden = HERE !== "new";
  panelCurrent(HERE);
  // 2a. AND NOBODY IS TOLD WHICH SESSION THIS PAGE NOW SHOWS (2026-11-10, card t20261110-051705-1fd2). The one
  // reader of that fact was the relay's acknowledgement of a message, and both are deleted: a switch moves HERE,
  // and HERE is what every other reader of this page is about.
  // 2b. AND THE SESSION THIS PRESS ARRIVED AT IS STARTED IF ITS ROW SAYS IT IS CLOSED (card
  // t20261024-035214-0959). Arriving at a session inside the document must be the same act as pressing
  // the row on the machine's own home, and what was missing was the ASK: the arriving row sat under the
  // divider still saying `closed` while its conversation was on screen.
  //
  // THE PAGE ASKS, AND THE ROUTE IS THE SAME ONE THAT ANSWERS A LOAD (`POST /session/<id>/open`): it is
  // idempotent, it answers the row, and it stamps nothing for a session that is already running — so
  // this is safe to call on every switch, on either home, and a press on a RUNNING row issues nothing at
  // all (`panelOpen` says why). Not awaited: the switch continues while the machine starts the session,
  // and the row is what reports it.
  panelOpen(id);
  // A SWITCH IS NOT A PUT-AWAY, so the fold below must forget NOTHING. `#appclose` is a person saying "I am
  // done with this app", and that is what `foldApp`'s removal is for; this is a person saying "show me that
  // session", and a per-session memory is only worth having if coming back to A finds A as you left it. The
  // owner is cleared rather than the fold being skipped, because the panel still has to be hidden -- and
  // `foldApp` forgetting `appOwner` with no owner is exactly "this fold puts nothing away".
  appOwner = null;
  foldApp();
  // 3. THE EXCHANGE -- and `openedBySwitch` is set BEFORE it, because its open handler is what reads it.
  resetConversation();
  openedBySwitch = true;
  // Close this one, open that one - through the one function that replaces an exchange, so a switch cannot leave
  // an old exchange open and a pending retry cannot build a second socket after it.
  replaceSocket();
  // 4. THE PARTS OF THE PAGE THAT ARE PER SESSION AND NOT PER EXCHANGE -- exhaustive, and every one of them
  // keyed off `HERE` at load. The chips and the draft are the person's own work in that session, so they are
  // put away and brought back rather than cleared.
  inp.value = "";
  restoreDraft();
  autoGrow();
  CHIPS = CHIP_KEY + HERE;
  loadChips();
  // THE APP PANEL IS SURFACE STATE, PER SESSION (`visitApp`): what THIS VISIT had open in the session being
  // arrived at, or nothing at all. It is handed over HERE, after `drawTabs([])` has drawn the empty strip,
  // because that call is the outgoing app's fold -- the arriving strip is the one that may open anything,
  // and only once it has proved the app still exists.
  drawTabs([]);
  pendingApp = nextApp;
  // AND THE ARRIVING STRIP TAKES A BASELINE, NOT A REVEAL. `drawTabs([])` has just set `drewStrip`, and a
  // reveal count is loombot's own and never cleared -- so an app started with "somebody asked to see me"
  // arrives carrying it, and acting on that mounts the app into a session the person has only just
  // arrived at. That is the bug this card is about (see `visitApp`); a count that moves after this strip
  // is an ask made DURING the visit, and it mounts exactly as it always did.
  drewStrip = false;
  refreshTabs();
}

/**
 * A ROW IS STILL A LINK, AND THE PLAIN PRESS INSIDE THIS DOCUMENT IS TAKEN HERE.
 *
 * The anchors stay exactly what they are (`platform.sessionAddress`), so cmd-click, middle-click, "open in a
 * new tab" and "copy link address" all still mean what they say: a NEW tab gets a real document from the
 * server. What changes is the ordinary left press in THIS tab, which used to throw this page away and fetch
 * the same bytes back. A modifier press is left to the browser, and so is any press already claimed.
 */
document.addEventListener("click", function (e) {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) {
    return;
  }
  // AND `a.open` IS THE NEW-SESSION DOOR, which is the same move to the address `/`: `popstate` has always
  // switched it in-page (`sessionAt` answers `"new"` for anything that is not `/session/`), so a press on
  // it used to be the only way to reach the picker that cost a whole document. Back to it was 69 ms and the
  // press was 1,200 ms - the same destination, two prices, decided by how you got there.
  // **THE HOOK IS THE ROW'S OWN CLASS, NOT THE LIST IT IS DRAWN IN** (2026-11-24, the owner's phone: a press
  // on a welcome row on the relay opened /session/<id> and got the edge's 404). It used to be `#wslist a`,
  // which is ONE of the two places `panelRow` draws a row — so a press on the picker's welcome fell through
  // to the browser, which followed the href. `.ws` is the class `panelRow` puts on its link
  // (client/panel.js), so this follows the row wherever a row is drawn, and a third surface needs no third
  // selector.
  // **ONLY A LINK IS A NAVIGATION** (2026-12-01): a row with no address is drawn as a BUTTON (`client/block.js`), and
  // its press belongs to whoever put it there - the model list sets the default model. So this asks for the ANCHOR
  // and not for the class, which is what the sentence below already said a row without an address was not.
  var a = e.target && e.target.closest ? e.target.closest("a.blockmain, a.open") : null;
  if (!a) return;
  // A ROW WITH NO ADDRESS IS NOT A NAVIGATION, AND `null` IS NOT AN ADDRESS (card t20261024-034422-d92f).
  // `panelRow` leaves the `href` off a row the machine sent with no id, and `new URL(null, location.href)` is
  // the path `/null` - an id nothing has, reached by pressing a row that names nothing. So the press is
  // answered HERE, in the one place that turns a link into an id: said, and not followed. It is the same
  // sentence `switchTo` gives an id it cannot address, because it is the same fact.
  var href = a.getAttribute("href");
  if (typeof href !== "string" || href === "") {
    e.preventDefault();
    // ON A PHONE THE LIST IS OVER THE COMPOSER, which is where the sentence is: close it so the answer to the
    // press is what the reader sees, exactly as a switch does.
    if (onPhone()) setDrawer(false);
    say("that session has no address, so there is no page to open");
    return;
  }
  var target = new URL(href, location.href);
  var path = target.pathname;
  // THE SETTINGS DOOR IS ALSO `a.open` AND IS NOT OURS: it opens the sheet inside panel.js, and this document
  // already IS the settings page (one document since 2026-10-23). Taking it here would push an address that
  // never loads and lose the sheet.
  // **AND THE ACCOUNT DOOR IS NOT OURS EITHER** (2026-11-27): `#acctgo` - the phone's account row,
  // `shared/account_line.ts` `phoneRow` - goes to the ROOT of the origin this document is served from, which is the
  // servers page. It wears `.open` for its SHAPE, like every other row of the drawer, and `sessionAt("/")` reads that
  // address as the PICKER: a switch would replace the page with the new-session view instead of opening the servers
  // page. That is the defect the row's previous href (another origin) fixed by never reaching this handler at all, so
  // the row is named here instead, and a door out of this document is left to the browser.
  if (a.id === "provbtn" || a.id === "acctgo") return;
  // **AND A DOOR TO ANOTHER ORIGIN IS A NAVIGATION, NOT A SWITCH** (the owner, 2026-11-27, from his own screenshot:
  // pressing the phone's account row "opens a new session page, not the account page"). That row wears `.open` for
  // its SHAPE - it is one of the drawer's three rows - so `closest(".ws, a.open")` took its press, read
  // `<account origin>/account` as the path `/account`, and switched this document to a session that is not there:
  // `/`, the new-session page. The account page lives on the ACCOUNT's origin and no switch inside this document
  // can reach it, so the press is left to the browser, which is the only thing that can follow it. A same-origin
  // door is still ours - that is every row this handler was written for.
  // THE DOCUMENT'S OWN ORIGIN IS SPELLED FROM ITS ADDRESS: a browser reports `location.origin` as exactly this,
  // and `href` is the field every fake page in this tree can answer (`tests/fixtures/loombot_page.ts`).
  if (target.origin !== new URL(location.href).origin) return;
  var id = sessionAt(path);
  e.preventDefault();
  // ON A PHONE THE LIST IS THE DRAWER, and it is over the conversation: a switch that left it open would show
  // the reader the list they just chose from instead of the session they chose.
  if (onPhone()) setDrawer(false);
  switchTo(id);
});

/** BACK AND FORWARD ARE THE SAME MOVE, with the address already where it should be. */
addEventListener("popstate", function () {
  switchTo(sessionAt(location.pathname), false);
});
