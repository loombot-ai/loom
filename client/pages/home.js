// THE HOME PAGE'S OWN SCRIPT, after the panel's: start a session, or say why not. It is the page at `/`
// -- the one with no session in it -- and it is a MODULE now (2026-10-15), so the four things it needs
// from the panel are imports rather than names it happened to share a scope with.
// deno-lint-ignore-file no-var
// (client/README.md: why this one is off here, and why every other rule is on.)
import {
  authedFetch,
  contentBase,
  imeEnter,
  panelFirstPaint,
  refreshPanel,
  saveDraft,
  syncBarSpace,
} from "../panel.js";

// STARTING IS ONE REQUEST: the text, and nothing else. No directory is asked for and none could be used —
// the row is created in the loomd workdir, and the text is its first request, which is also the name the
// panel will show for it. A refusal keeps what you typed where it is and says why; the box stays live, so
// pressing Enter again sends the same words.
var busy = false;
function say(text, bad) {
  var m = document.getElementById("startmsg");
  m.textContent = text || "";
  m.className = bad ? "err" : "";
  m.hidden = !text;
  // Whether this line is on screen changes the bar's height, so the room reserved under the page changes
  // with it -- the same call the conversation page's own refusal line makes (syncBarSpace, PANEL_JS).
  syncBarSpace();
}
async function startSession() {
  if (busy) return;
  var box = document.getElementById("in");
  var text = box.value.trim();
  if (!text) {
    box.focus();
    return;
  }
  busy = true;
  say("", false);
  var res;
  try {
    res = await authedFetch("/apis/sessions", {
      method: "POST",
      body: JSON.stringify({ text: text }),
    });
  } catch (e) {
    say("could not reach loomd: " + (e && e.message ? e.message : e), true);
    busy = false;
    return;
  }
  // A 401 is a lost cookie, not a bad message: telling someone their words were refused sends them
  // looking in the wrong place. Same reason as the panel's own read - authedFetch renews the session and
  // repeats the request, and null means the door is taking over.
  if (res === null) return;
  var r = await res.json();
  if (!r.ok) {
    say(r.reason || "that did not start a session", true);
    busy = false;
    box.focus();
    return;
  }
  // The session EXISTS now, and the conversation is already running: the server handed the text to the
  // agent before it answered. So this is a move to look at it, not a send.
  //
  // AND THE DRAFT GOES WITH THE WORDS. This is the rule the conversation page's send() already follows,
  // for the same reason it states: a message that is on its way must not be restored as something still
  // unsent the next time the page is opened. Emptying the box and saving IS how send() drops its own key --
  // saveDraft removes the key for an EMPTY box rather than storing an empty string (PANEL_JS).
  box.value = "";
  saveDraft();
  // THE PAGE'S OWN MOUNT: `/a/<id>` where loomd serves this picker, `/d/<device>/a/<id>` where the edge
  // does -- and a root-absolute move would leave the device behind, after which nothing on the page can
  // say which machine it is talking to (base, PANEL_JS).
  location.href = contentBase() + "/a/" + encodeURIComponent(r.id);
}
document.getElementById("in").onkeydown = function (e) {
  // ENTER STARTS, Shift+Enter makes a line, and an IME's own Enter is neither -- that rule, and the
  // measurement behind it, are in ONE place now (imeEnter, PANEL_JS), asked by both composer boxes: an
  // Enter that commits a pinyin, kana or hangul candidate is the IME's, not the person's. This is the only
  // way to start: no button, exactly as a composer has none.
  if (e.key === "Enter" && !e.shiftKey && !imeEnter(e)) {
    e.preventDefault();
    startSession();
  }
};
panelFirstPaint(null);
refreshPanel(null);
// **THE 3-SECOND POLL IS GONE FROM THIS PAGE TOO** (2026-10-20, card t20261020-015916-ab90), and WHAT
// REPLACED IT IS THE FALLBACK, NOT THE NUDGE -- because THIS PAGE OPENS NO SOCKET. The nudge the session page
// hears is a frame on the socket that page already holds: client/conversation.js opens it (the only page in
// client/ that opens one) and reads the sessions event on it, in the frame handler its own openSocket wires.
// Nothing on this page does, and the panel it imports opens none either (it names a socket only in comments),
// so hearing a nudge would mean a NEW connection. The session page's own fallback is the honest answer
// instead, and it is the same shape, on the same events: a tab that comes back to being visible, and a window
// that takes focus -- which is exactly the moment somebody is about to read the list. A tab the browser froze
// (a phone in a pocket, a laptop with the lid shut) can have missed anything at all; this is the read that
// costs nothing while nobody is looking. There is no tab strip on this page, so nothing else to refresh, and
// the re-read on every socket OPEN has no socket to ride here.
function refreshNow() {
  if (document.visibilityState !== "visible") return;
  refreshPanel(null);
}
addEventListener("visibilitychange", refreshNow);
addEventListener("focus", refreshNow);
