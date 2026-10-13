// The page at `/`: the NEW-SESSION page, as a DOCUMENT.
//
// **THIS PAGE ASKS NOTHING** (Xiaohu, 2026-10-01: "we no longer need to ask user to select a workdir. The
// session boundary is the loomd workdir"). A session does not choose a directory, so this page has nothing
// to ask: the directory is where loomd was STARTED, decided once, and that IS the scope (2026-10-05: there
// is no --scope flag, so nothing can disagree with it). So the grant sentence below says it ONCE, in the
// place a person starts a session, rather than leaving it to be discovered afterwards by being surprised.
//
// **AND THE SESSION IS LAZY**: it does not exist until the first request, so this page has NO ID and no row.
// The box below is the whole page: you type, you send, `POST /sessions` creates the session WITH that text as
// its first request (which is also its name), and you land on `/a/<id>`. Two tabs left open here make two
// sessions, which is acceptable — the alternative is the row with nothing said in it that lazy creation
// exists to not have.
//
// Split out of `loomd/serve.ts` byte for byte, and it is its own file for the reason every literal in this
// directory is: a page source is a template literal, and a stray backtick or interpolation ends the string
// and makes everything after it unparseable. The big literal is the LAST thing in the file.
import { PANEL_JS, panelHtml, SHELL_CSS } from "./web.ts";
import { ICON_LINKS, menuMark, navMark } from "./brand_icon.ts";
// THE ACCOUNT LINE: what this machine is signed in as, and the one control that changes it. Its own small
// module because the DAEMON fills the same hole in on every request (`page_assets.ts`), and that module may
// not import this one -- the authored PANEL_JS above would come with it.
import { accountBlock, type AccountView, SIGNED_OUT } from "./account_line.ts";

// THE SHEET IS NOT HERE: `/` is styled by the same SHELL_CSS the conversation page is (`loomd/web.ts`), so
// the theme, the panel, the chrome and this page own controls are ONE string. A second sheet is a second
// place the theme, the panel width and the type scale are decided, which is what the 2026-09-30 unification
// removed.

/**
 * One head, one body: with no directory to choose there is one page, and the head lives in one place so a
 * viewport tag cannot exist on one page only.
 */
const shell = (title: string, body: string) =>
  `<!doctype html>
<html><head><meta charset="utf-8"><title>${title}</title>
${ICON_LINKS}
<meta name="viewport" content="width=device-width, initial-scale=1, interactive-widget=resizes-content">
<style>
${SHELL_CSS}</style></head><body>
${body}</body></html>`;

/**
 * The page you get with NO session chosen: `/`, which is the welcome AND the place a session starts.
 *
 * ONE PAGE, ONE ADDRESS. A retired address stays DELETED rather than redirected: a redirect is a second
 * address that still works, and a second address for one thing is the defect a redirect would preserve.
 *
 * THE FORM ASKS ONE QUESTION, and it is not "where": it is "what are you working on", in the shape of a
 * first message. What a directory needs said about it is one sentence under the heading, and it is the SAME
 * sentence for every session this loomd will ever start — because there is one boundary, and it was chosen
 * when the process was started.
 *
 * NO NEW-SESSION CONTROL IN THE PANEL: this page IS where a session starts, so a link here would point at
 * the page you are standing on. `tests/loomd_routes_test.ts` holds this page to linking nowhere at all.
 *
 * The panel POLLS here, with no current row: this is where you sit while an agent works, and a session
 * going busy has to show without a reload.
 *
 * **AND IT SAYS WHETHER THIS MACHINE IS SIGNED IN** (Xiaohu, 2026-10-12): remote access is what a person
 * comes to this page to understand, and the panel is the only surface a LOCAL browser has. `accountBlock`
 * owns the markup and the words; what arrives here is a view of the machine (`AccountView`), built from the
 * session file and the relay by the server that is answering (`routes.ts`).
 *
 * THE SECOND PARAMETER IS BACKWARD COMPATIBLE ON PURPOSE: a caller that knows nothing about an account
 * (`page_script_names.ts`, a test, a person reading the page) gets `SIGNED_OUT`, and the BUILD passes
 * `ACCOUNT_SLOT` instead of a view, because a sketch is built once and an account is a request fact.
 */
export function homePage(workdir: string, account: AccountView | string = SIGNED_OUT): string {
  return shell(
    "loom",
    `<!-- THE TOP ROW, and on this page it is the brand and the list control, and NOTHING ELSE: no #where, because there is
      no current session; no #tabs and no app controls, because this page has no conversation and no app.
      The attention badge rides inside the control, as it does on the conversation page: on a phone the
      list starts CLOSED, and a closed drawer that hid a session needing you would be the one thing this
      layout must not do. -->
<div id="top">
<button id="menu" class="topbtn" type="button" aria-controls="panel" aria-expanded="true"
  title="Hide the session list" aria-label="Hide the session list">${menuMark()}<span id="menubadge" class="dot"
  hidden></span></button>
<!-- THE BRAND, the same span the conversation page carries (web_page_html.ts): one row, one shell, so the
     name sits in the same place on both pages. The loombot mark is not here: it went into the list control,
     which is the one control all three pages carry (Xiaohu, 2026-10-10), and it is one STRING, 'menuMark()' in
     brand_icon.ts, so a page cannot show one mark and not another. -->
<span id="brand">loom</span>
</div>
<main id="home">
<section class="welcome">
<!-- THE MARK, AND THE SAME SENTENCE THE HOME PAGE OPENS WITH (Xiaohu, 2026-10-11). The page had no loom mark
     of its own: the one in the top row belongs to the list control, so the first thing a person reads here
     said nothing about which product it is. navMark() is the mark painted for a DOCUMENT -- currentColor kept,
     no baked-in ink -- so it takes the h1 colour and moves with the theme; the favicon form would pin it to
     the light-strip colour and go invisible on a dark page.

     AND NOTHING AFTER THE LEDE (Xiaohu, 2026-10-11: "your message is the session name in the list, and
     everything after it goes in that one conversation. 这句话真的有必要说吗?" -- no). It said three things
     and two were already on the screen twice: the h2 above says start a session and the box placeholder says
     "say something -- Enter starts the session", and "everything after it goes in that one conversation" is
     what every conversation UI is. The one fact that is NOWHERE ELSE and changes what a person types -- the
     first message becomes the session name, clamped to 48 characters or 7 words (loom/sessions.ts) -- is
     discovered in the list a second later, and the page should say what it IS, not narrate what happens. -->
<h1><span class="mark">${navMark()}</span>welcome to loom</h1>
<p>An intuitive, productive coding agent. Tools, memory, long-running jobs and browser use all work the way you would expect.</p>
</section>
<h2>start a session</h2>
<!-- WHAT THIS SESSION MAY TOUCH, said before it starts rather than discovered afterwards. THE DIRECTORY IS
     THE GRANT, and there is exactly one to state: the directory loomd was started in, which IS the scope. It is the same line on every session this loomd serves, which is the point — the question
     was answered once, when the process started (loomd/serve.ts). -->
<p id="grant">This session may read and write <code class="inline">${workdir}</code>.</p>
<!-- THE ACCOUNT: whether this machine is signed in, and the one control that changes it. THE STATE IS THE
     SERVER'S, written in as the page is served (page_assets.ts fills the sketch's slot with
     accountBlock(view)): the sketch is built once, and which account a machine holds is not a fact of the
     build -- the same reason the directory above is a slot and not a path. So the words arrive with the
     document, nothing has to run before the paint, and a browser with no script at all still reads the
     truth. BOTH CONTROLS ARE FORMS: a press navigates and the answer is a 303. -->
<div id="account">
${accountBlock(account)}
</div>
</main>
<!-- THE BOX IS THE BOTTOM BAR, and it is the SAME bar a session's composer uses: #bar is fixed to the
     bottom, #row is the 900px column centred in it. The place you type the first thing into should be the
     place you type everything else into, rather than a row under a heading halfway up the page (Xiaohu,
     2026-10-01, with the two pages photographed side by side). #startmsg rides above it exactly where a
     session's refusal line rides above its composer, and main carries the room the fixed bar needs (#home
     in web_shell_css.ts, the same 96px #log reserves on the conversation page). -->
<div id="bar">
<p id="startmsg" role="status" hidden></p>
<div id="row">
<textarea id="in" rows="1" autofocus autocomplete="off" spellcheck="false"
  placeholder="say something — Enter starts the session"></textarea>
<!-- AND NO BUTTON, because a session's composer has none: ENTER IS THE SEND ON BOTH PAGES (Xiaohu,
     2026-10-01, after this row moved down here). The box is the one control, and what Enter does to it is
     the rule at the bottom of this page — the composer's own rule, copied. -->
</div>
</div>
<!-- THE SCRIM AND THE PANEL, in the conversation page order and for the same reason: no z-index exists on
     either page, so document order is what paints the scrim over the content and the panel over the scrim.
     panelHtml is the conversation page markup verbatim, INCLUDING the new-session door -- which this page
     draws DISABLED rather than not at all (Xiaohu, 2026-10-11: "keep the button, and show it on the new
     session page too, just greyed out"). Removing it made the sidebar lose the one line that says where you
     are, which is what he reported as confusing; it is not pressable, and takes no focus, because a link
     back here would throw away a half-typed first message -- and this page IS where a session starts. -->
<div id="scrim"></div>
${
      panelHtml(
        '<a class="open current" href="/" aria-current="page" aria-disabled="true" tabindex="-1">new session…</a>',
      )
    }
<script>
${PANEL_JS}
// STARTING IS ONE REQUEST: the text, and nothing else. No directory is asked for and none could be used —
// the row is created in the loomd workdir, and the text is its first request, which is also the name the
// panel will show for it. A refusal keeps what you typed where it is and says why; the box stays live, so
// pressing Enter again sends the same words.
var busy = false;
function say(text, bad) {
  var m = document.getElementById('startmsg');
  m.textContent = text || '';
  m.className = bad ? 'err' : '';
  m.hidden = !text;
  // Whether this line is on screen changes the bar's height, so the room reserved under the page changes
  // with it -- the same call the conversation page's own refusal line makes (syncBarSpace, PANEL_JS).
  syncBarSpace();
}
async function startSession() {
  if (busy) return;
  var box = document.getElementById('in');
  var text = box.value.trim();
  if (!text) { box.focus(); return; }
  busy = true;
  say('', false);
  var res;
  try {
    res = await authedFetch('/sessions', { method: 'POST', body: JSON.stringify({ text: text }) });
  } catch (e) {
    say('could not reach loomd: ' + (e && e.message ? e.message : e), true);
    busy = false;
    return;
}
  // A 401 is a lost cookie, not a bad message: telling someone their words were refused sends them
  // looking in the wrong place. Same reason as the panel poll - authedFetch renews the session and
  // repeats the request, and null means the door is taking over.
  if (res === null) return;
  var r = await res.json();
  if (!r.ok) {
    say(r.reason || 'that did not start a session', true);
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
  box.value = '';
  saveDraft();
  location.href = '/a/' + encodeURIComponent(r.id);
}
document.getElementById('in').onkeydown = function (e) {
  // ENTER STARTS, Shift+Enter makes a line, and an IME's own Enter is neither -- that rule, and the
  // measurement behind it, are in ONE place now (imeEnter, PANEL_JS), asked by both composer boxes: an
  // Enter that commits a pinyin, kana or hangul candidate is the IME's, not the person's. This is the only
  // way to start: no button, exactly as a composer has none.
  if (e.key === 'Enter' && !e.shiftKey && !imeEnter(e)) {
    e.preventDefault();
    startSession();
  }
};
panelFirstPaint(null);
refreshPanel(null);
panelTimer = setInterval(function () { refreshPanel(null); }, 3000);
</script>`,
  );
}
