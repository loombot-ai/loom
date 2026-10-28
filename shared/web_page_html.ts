// The markup both pages are built from: the panel's ONE definition (panelHtml, which each page opens with
// its own link, or none) and the conversation page's document, PAGE.
//
// Its own file for the reason every literal in this directory has one: a page's source is a template literal,
// and a stray backtick or ${ in it ends the string and makes everything after it unparseable. Split out of
// web.ts on 2026-09-30. WHAT THIS FILE NO LONGER HOLDS (2026-10-15) is the page's SCRIPT: the client's code
// is real modules under client/, and this document carries an empty `<script>` element that
// `loomd/page_assets.ts` turns into a `<script src>`. web.ts re-exports what this file defines.
import { SHELL_CSS } from "../shared/web_shell_css.ts";
import { ACCOUNT_SLOT, accountBlock } from "../shared/account_line.ts";
import { menuMark, navMark } from "../shared/brand_icon.ts";
import { documentShell } from "../shared/document_shell.ts";
// KATEX IS NOT IN THIS DOCUMENT, and that is the change of 2026-10-14. It used to be interpolated into the
// script below, as a FILE read by `web_katex_js.ts`: the library and the page's own code rode in ONE URL
// that a phone fetched again whenever a line of the page changed. It is a file of its own now, built into
// the artifact and written into the document AHEAD of this script by `page_assets.ts` (its `BEFORE`, which
// says why the order is load-bearing). The math branch in PAGE_JS reads the global that file defines.
//
// THE SIZE OF WHAT MOVED, re-measured 2026-10-15 from `loomd/page_assets.json`: `libs.katex.asset.text` is
// 273,596 characters and `scripts.session.release.text` is 81,625 — the library is more than three times
// the page's own code, and it is no longer in the URL that code changes. The move itself, from the same
// artifact (`scripts.session.release.text`): 341,056 bytes at `ddda062^` with the library in it, 80,584 at
// `ddda062`, which is the commit that took it out.

/** The page as authored. No framework: a second renderer should not need a toolchain to write one. */
/**
 * The page loomd serves for one SESSION, at `/a/<id>`.
 *
 * ONE string for every session, and exported rather than duplicated: a second copy of the renderer is a
 * second account of a conversation, and the two would drift. (It was also the page `loom --serve` mounted
 * at `/`, which is what "shared by two binaries" used to mean here; that flag is gone and the argument
 * against a second copy is not.)
 *
 * It derives its WebSocket path from location.pathname, so the same HTML works for any `/a/<id>` with no
 * templating — the address is the only thing that distinguishes one tab from another.
 */
// **`String.raw`, and it is load-bearing.** A plain template literal PROCESSES escapes, so every regex in
// the page script would need doubled backslashes (`\\s` to mean `\s`) — and getting that wrong does not fail
// loudly: the file's note below records a stray escape turning into a line comment and eating the next
// statement, with the browser reporting the fault two lines away. Four separate times in one day an edit to
// this string was broken by escaping, three of them in COMMENTS rather than code.
//
// With `raw`, a backslash reaches the browser verbatim and regexes can simply be written. What still cannot
// appear is a bare backtick (it ends the literal) or `${` (it interpolates) — and `raw` will not let those be
// escaped either, since the backslash would survive. So the one line that needed them, the WebSocket URL, is
// plain concatenation now.
/**
 * THE PANEL, one definition for every page loomd serves.
 *
 * The session list on `/` and the list on `/a/<id>` are THE SAME LIST, so its markup is defined once
 * rather than twice. That is the argument `PANEL_CSS` and `PANEL_JS` beside it already rest on, one level
 * up: two copies of a panel is how two pages come to disagree about what a session row is, and the panel
 * is the one place you read every session's state from.
 *
 * ONE THING DIFFERS, so it is an argument rather than a second copy:
 *
 *   - THE `new session…` LINK. The conversation page needs it, because that is how you get back to the
 *     picker; and `/` IS the picker, so a link from it to itself is a control that appears to do nothing.
 *
 * AND THE MODEL'S DOOR IS NO LONGER ONE OF THEM (card t20261022-t20261023-024629-d583). It used to take a
 * third value, `"here"`, which drew the door greyed on `/settings` because that page was a document of its
 * own (Xiaohu, 2026-10-11: 同理，设置页面也可以保留按钮，只是变灰就好). There is no such page now: the
 * settings sheet is in THIS document, over this panel, and its door is one plain anchor to `#settings` on
 * every address the document answers - the client turns it into the fragment (`client/panel.js`), and a
 * script-less page still has a real `/settings` link. So the parameter that chose between the three is gone
 * rather than left at its default.
 *
 * NO `data-open` AND NO BANNER: the phone's list is a DRAWER on `body[data-drawer="open"]` (SHELL_CSS), the
 * same attribute the conversation page's phone layout uses, so the panel carries no state of its own and
 * means the same thing at every width.
 *
 * Two nested divs close at the end on purpose: `#panel` and `#wsbody`, exactly as they nest on the
 * conversation page, because `#wsbody` is what the panel's own code clears and redraws.
 */
export const panelHtml = (openLink: string) => {
  // THE MODEL'S DOOR, AND IT IS AN ANCHOR: /settings is a real address on both hosts, so the browser can
  // follow it like any other link - no handler of its own, no target="_blank" (a second tab is not what a
  // settings link means), and cmd-click, middle-click and 'copy link address' all work. The script then
  // points it at the `#settings` FRAGMENT, which is the same place without the navigation
  // (`client/panel.js`), and a page whose script never runs still has a working link to the sheet's address.
  // It carries the same class the `new session…` link does, which is what makes the sidebar's two buttons one
  // shape at one width with one gap.
  const model = '<a id="provbtn" class="open" href="/settings"' +
    ' title="The model every new session runs on: press to change it"' +
    ' aria-label="The model every new session runs on">add model</a>';
  return `<div id="panel">
<h2>sessions</h2>
<!-- THE MODEL, FIRST UNDER THE TITLE, because a first-run user has no session row to press: the empty
     state has to be reachable without hunting, and this is the one control that reaches it. THE LABEL IS
     THE STATE - 'model: <name>', or 'add model' until something resolves - and the script writes it from
     the same answer it draws the list from, so the two cannot disagree. -->
${model}
<!-- THE ONE LINE THAT KEEPS THE EMPTY STATE LEGIBLE: 'there is no model yet, and a new session needs
     one' is readable WITHOUT pressing anything, and the control above it is where it is fixed. -->
<p id="provhint" class="provnote" hidden>No model is configured yet, and a new session needs one.</p>
<!-- THE ACCOUNT: whether THIS MACHINE is signed in, and the one control that changes it. It
     lives here rather than under the grant sentence because the sidebar is on every page, so the state
     travels with the person instead of with the one page that happens to have a session. The words are
     still the SERVER’S (page_assets.ts fills this slot as the page is served), and both controls are
     forms: a press navigates and the answer is a 303. -->
<div id="account">
${accountBlock(ACCOUNT_SLOT)}
</div>
<div id="wsbody"><div id="wslist"></div>
<div id="panelmsg"></div>
${openLink}</div></div>`;
};

export const PAGE = documentShell({
  title: "loom",
  css: SHELL_CSS,
  body: String
    .raw`<!-- THE TOP ROW: the list control, the brand, where you are (phone only), and ONE control for the apps. Each control is
     a real button or a real link, labelled for the mouse (title) and for a screen reader (aria-label); the
     page script keeps both in step with the state. -->
<div id="top">
<button id="menu" class="topbtn" type="button" aria-controls="panel" aria-expanded="true"
  title="Hide the session list" aria-label="Hide the session list">${menuMark()}<span id="menubadge" class="dot"
  hidden></span></button>
<!-- THE BRAND: the page's own name, beside the list control, so the row says WHICH app this is before you
     have read anything in it (Xiaohu, 2026-10-02). Plain text and not a link — see the #brand rule for why. The
     loombot mark is NOT here any more: it went into the list control, at the row's left end, which is the one
     place in this row that is the same on all three pages (Xiaohu, 2026-10-10). -->
<span id="brand">loom</span>
<span id="where"><span id="wheredot" class="dot"></span><span id="wherename"></span></span>
<!-- ONE CONTROL FOR EVERY APP, and the reason is width: one tab per app costs n tabs, so on a phone the strip
     scrolls and the controls sit at the edge of a row that has already run out of room. This costs one button
     whatever the number (Xiaohu, 2026-09-30), and
     the button NAMES the app on screen — so the row still answers "what am I looking at" without being
     opened, which a row of equal-looking tabs only did by colour.

     #tabs and #appclose keep their ids and their behaviour: a row of apps, and a button that hides the
     panel. Only where they live changed. -->
<button id="appmenubtn" class="topbtn" type="button" aria-haspopup="true" aria-expanded="false"
  aria-controls="appmenu" title="Apps" aria-label="Apps"><span id="appmenulabel">Apps</span><span
  id="appmenucaret" aria-hidden="true">▾</span></button>
</div>
<!-- **THE WELCOME, AND IT IS THE PICKER'S — ALWAYS, NOT AN EMPTY STATE** (Xiaohu, 2026-10-22: "Clicking
     new session should go to the home page, and it should show the welcome message whether or not there are
     other sessions"). / on a machine and the edge's /client/ are ONE document with no session in it, so the
     greeting belongs where that document draws its new-session state and not in a second page — which is
     where these three pieces came from (loomd/home_page.ts, deleted at 4ddf8db).

     THE MARK, THE H1 AND THE LEDE, and nothing else. #grant and #startmsg are gone on purpose (the workdir
     sentence moved to GET /apis/instance), and the greyed new-session row is gone because the list is live
     now. navMark() and not the top row's control mark: this one is painted for a DOCUMENT, in currentColor,
     so it takes the h1's colour and is visible in both themes.

     HIDDEN IN THE MARKUP, AND THE PAGE SCRIPT IS WHAT SHOWS IT (client/conversation.js: one line,
     welcome.hidden = HERE !== "new"). It cannot be decided here, because the edge serves ONE file at /,
     /client/ and /s/<id> (tools/client_build.ts) and so cannot tell a picker request from a session's: the
     difference is the PATH, which is what says the document is a picker. AND IT IS NOT AN EMPTY STATE —
     nothing about the session list reaches this element, so it is here with zero rows and with twenty, and
     tests/loomd_routes_test.ts asserts it at both counts so a later tidy-up cannot make it conditional.
     #welcome carries no author display rule, so the user agent's own [hidden] { display:none } is the whole
     of what hides it (tests/hidden_attribute_pages_test.ts says why that is worth a note). -->
<div id="welcome" hidden><div class="inner"><section class="welcome">
<h1><span class="mark">${navMark()}</span>welcome to loom</h1>
<p>An intuitive, productive coding agent. Tools, memory, long-running jobs and browser use all work the way you would expect.</p>
</section></div></div>
<div id="log"></div>
<div id="bar">
  <!-- THE STATUS ROW: the context reading, then the agent count. The count is a FOCUSABLE element carrying
       its card, so the card opens on hover AND on keyboard focus (Tab), the way the composer buttons do;
       a native title tooltip could not align the card's columns and truncates on some platforms. -->
  <!-- THE STATUS LINE SAYS SO BEFORE THE SCRIPT DOES. #status ships with the text the page script would write
       first anyway, and the module overwrites it on its first connection attempt (client/conversation.js). Two things
       fall out of that, both measured against a real report (an iPhone, 2026-09-30, where the status line was
       missing over a composer that worked perfectly): the row cannot COLLAPSE while the page is loading — an
       empty #status plus a hidden #agents is exactly the state the :has() rule below hides — and a module
       that never arrived is visible as text that never changes instead of as a page that says nothing about
       why. THE WORD IS loading, NOT connecting: connecting is what the module writes once it IS running, so
       text that never becomes connecting tells the two states apart, and loading is true either way. The
       alternative, a second classic script watching for the module absence and saying so, was rejected:

       page's ONE script is a module by design, and web_test.ts fails the build if a second one appears. -->
  <!-- THREE PARTS, ONE ORDER: what the root is doing, the agent count, the context reading (Xiaohu,
       2026-10-09: the count belongs BEFORE ctx). They are separate elements because the ORDER is a design
       decision and the separators between them are CSS, so a part with nothing to say leaves no dot behind.
       A FOURTH PART WAS HERE FOR A DAY: the app socket's refusal count, in an element of its own. Xiaohu had
       it taken off the row on 2026-10-10 - there is no need for "4 refused" on the bar - and a refusal is
       read where it happens instead: one line on loomd's log per refusal (loomd/admissions.ts), while the
       count itself still crosses in the frame (routes.ts), which is where that number belongs. -->
  <div id="statusrow"><div id="status">loading…</div><div id="agents" tabindex="0" aria-describedby="agentcard"
    hidden><span id="agentcount"></span><div id="agentcard" role="tooltip"></div></div><div id="ctx"></div></div>
  <!-- ATTACHMENT CHIPS: what a paste or a drop attached, each removable before send; and the composer own
       line for a refusal (not an image, too big, past --max-inline-imgs). Both drawn by the page script. -->
  <div id="chips" hidden></div>
  <div id="composermsg" role="status" hidden></div>
  <div id="row">
  <!-- NO SEND BUTTON, and no control on this row but the box (Xiaohu, 2026-09-30: "let's also remove the
       send button next to the input box. The user can always press enter to send"). Enter sends and
       Shift+Enter makes a line -- inp.onkeydown below, which also refuses an IME's own Enter -- and a
       send while the socket is not open is QUEUED (wsSend/pending), so the button was never what kept a
       message from being lost. STOP had already gone to the session's ⋯ menu on 2026-09-29. The hint
       lives in the placeholder, which is the only place left to say it. -->
  <!-- NO name ATTRIBUTE, and that is deliberate (Xiaohu, 2026-10-24): iOS offers AutoFill Contact over this
       box even with autocomplete=off, inputmode=text and enterkeyhint=send - the same attributes that silenced it
       the day before. Safari's contact heuristic weighs the field's NAME heaviest, and this page never submits a
       form, so the attribute bought nothing and cost the composer a paragraph of phone numbers above the keys. -->
  <!-- WRAPPED IN A FORM WITH AUTOCOMPLETE=OFF, the second rung (Xiaohu, 2026-10-24, again): removing the name
       attribute did not stop it - iOS offered AutoFill Contact (home and work addresses this time) over a
       nameless box. Safari ignores autocomplete=off on the FIELD for contact autofill; the suppression that
       survives across versions is the FORM-level one, and this page never submits a form - a textarea does not
       trigger implicit submission, Enter is the page's own keydown - so the wrapper costs one refused submit.
       If this rung fails too, the next is contenteditable, which the contact heuristic does not classify at all. -->
  <form id="composerform" autocomplete="off">
  <textarea id="in" rows="1" autofocus autocomplete="off" inputmode="text"
    enterkeyhint="send" placeholder="say something — Enter sends"></textarea>
  </form>
  </div>
</div>
<!-- THE APP PANEL, empty until a tab is clicked. An IFRAME and not inlined markup, which is the
     load-bearing choice here: an app index.html is written by the MODEL, and this page never builds markup
     from model output (web_test.ts fails the build if it ever does). A separate document also keeps the app
     off the conversation DOM and away from its socket, so an app cannot read the transcript or speak as
     you. After the transcript on purpose: no z-index exists anywhere on this page, so a positioned box wins by
     coming later, and this one must sit over the transcript (the phone drawer comes later still). -->
<div id="app" aria-label="app panel">
  <div id="appgrip"></div>
  <!-- SANDBOX, set by the page script on EVERY frame it builds (conversation.js makeFrame -- there is
      more than one frame now, see #appframes below), and allow-same-origin is in it because it was
      MEASURED to be necessary, not for convenience.
       Without it the frame gets an OPAQUE origin, location.origin reads "null", and an app building its own
       socket URL from it throws before sending anything: headless Chrome, 2026-09-23, the app document and
       its app.js both loaded and the /ws handshake never arrived at the server at all. An app would also
       lose localStorage and same-origin fetch, so the strong sandbox does not make apps weaker, it makes
       them INERT, and mysteriously so. IT STAYS, and dropping it was NOT re-measured: the failure above is
       what an app written against the old example still does, and that is a real app rather than a
       hypothetical one.

       WHAT IS GUARANTEED NOW -- this is what the page token bought. The page no longer NEEDS same-origin:
       an app socket is admitted by a token SCOPED TO ITS OWN REGISTRATION, minted with it (registered.ts),
       spliced by loomd into the index.html it serves (routes.ts, appPageSnippet) and presented by the page
       as ?cred= -- and the session cookie, which only ever worked while the page was SAME-ORIGIN, is not
       an admission for an app's socket at all any more. The panel no longer reads or listens to anything
       in the app's document either: the app page posts a dismiss message instead (client/conversation.js). So a
       page served from ANOTHER ORIGIN is a configuration change rather than a rewrite of every app.

       WHAT REMAINS, stated rather than implied. Retained: no top-level navigation (an app cannot move this
       page), no popups, no plugins, no modals -- and ONE capability ADDED on 2026-10-28: ALLOW-DOWNLOADS,
       without which a sandboxed frame cannot save a file at all. MEASURED in headless Chrome: a real press
       on an anchor carrying a download attribute fired no download event under this sandbox, for a
       same-origin and for a cross-origin attachment URL, and one for each once the token was added (card
       t20261028-002834-882a, the viewer's Download row). It saves bytes the page was already given; it
       navigates nothing and downloads nothing by itself.

       STILL GIVEN UP: with allow-same-origin the frame can reach
       parent.document, so an app COULD read the transcript or call the page's send() -- the token is a
       credential for the app's own socket and says nothing about this document. That is acceptable only
       because an app is FIRST PARTY -- its bytes were handed to loomd by an MCP server this session's own
       agent started -- and the load-bearing protection is unaffected either way: the app's markup never
       enters this document, so it can never reach the transcript renderer, which is what web_test.ts
       guards. SERVING AN APP FROM ANOTHER ORIGIN is the remaining step, and it is what closes this:
       tracked, not done here. -->
  <!-- ONE FRAME PER OPEN APP, CREATED ON FIRST OPEN AND KEPT (card t20261025-165029-f0bb): this is the
       CONTAINER they live in, and the page script (client/conversation.js openApp) builds one sandboxed
       iframe per app inside it -- six at most, the least-recently-SHOWN evicted, and an eviction a real
       unload. A switch swaps which frame is displayed and never re-points one, so a switch is neither a
       reload nor a refetch: each frame keeps its own document, its own storage-backed read (the page
       contract, rule 8) and its own version stamp, and a hidden frame is still told loom/app-changed,
       which is what makes coming back instant and current at once. The sandbox each frame carries is the
       one the comment above; what is load-bearing there is load-bearing per frame. -->
  <div id="appframes"></div>
</div>
<div id="scrim"></div>
<!-- THE APP MENU, and it is DOWN HERE for the reason #panel is: this page sets z-index nowhere, so document
     order and position decide what paints over what (tests/web_test.ts asserts the zero). #app is
     position:fixed and comes before this, so a menu left up in #top would have opened UNDER the app panel —
     exactly the region it opens over on a desktop. After #app and #scrim, it paints above both.
     It is position:fixed and the page script places it under #appmenubtn on open (placeAppMenu), because
     from out here there is no positioned ancestor to hang off.
     THE LOOK IS THE THEME'S, and the class below is the whole of how (card t20261021-063446-f637): this menu
     was a rounded box with its own rows, the app pages' header menu was another, and the agent menu on a
     workspace row was a third that drew every row as its own bordered box. One class name now, and the rows,
     the separator, the padding and the marker for the app on screen come from shared/theme.ts. What stays
     here is what is INFORMATION -- the live dot inside an app row, and the action's own visibility. -->
<div id="appmenu" class="loom-menu-panel" role="menu" hidden>
<div id="tabs"></div>
<div id="appmenusep" class="loom-menu-sep" role="separator"></div>
<button id="appclose" type="button" role="menuitem" title="Hide the panel (the app keeps running)" aria-label="Hide the panel (the app keeps running)">Hide</button>
<!-- NOTHING ELSE, AND IT IS A DELETION RATHER THAN AN OMISSION. This menu carried ↗ "Open in Tab", a real
     link to the app's own URL, until 2026-10-24 (card t20261024-open-in-tab; Xiaohu: "keeping something
     unused accumulates bugs"). It went because it cannot work at the EDGE: an app's socket is bridged
     through the page that frames it, and a tab has no such page, so there the app would render and never
     connect. A control that works on this machine and cannot work at the edge is worse than no control.
     It was the menu's way OUT of the frame — the sandbox has no allow-popups, so window.open() from
     inside returns null (measured 2026-09-24) — and the one that is left is a cmd-click on a tab row
     (tabEl leaves a modified click to the browser on purpose), so nothing in the menu replaces it: a URL
     is not a file in this workspace, this panel opens the apps registered on it, and what a URL is gets
     said by the app that draws one. -->
</div>
<!-- THE SESSION LIST: a column on a desktop, a drawer on a phone (CSS above). After #app and #scrim on
     purpose, so on a phone it paints over both with no z-index.
     THE MARKUP IS panelHtml's, the same one the home page interpolates; the link it opens with (which is
     how you get back to the picker) is the one part the home page does not get, because there it would
     point at the page you are standing on. -->
${panelHtml('<a class="open" href="/">new session…</a>')}
<!-- THE SCRIPT ELEMENT IS A SEAM NOW AND NOT A PLACE FOR CODE (2026-10-15). This page's script is a
     module under client/ (client/pages/session.js); the build bundles it into /assets/<name>.<hash>.js,
     and loomd/page_assets.ts replaces this element with a script src that keeps these attributes.
     tools/page_build.ts REFUSES a document that has a script of its own, so this can only ever be the
     empty one: the panel, the composer and this page's own lines are that module's business.
     AND THE TAIL IS NOT HERE EITHER: documentShell closes the body and the document, and a second
     </body></html> on this line is what shipped 14 doubled bytes into loomd/page_assets.json and,
     through this same PAGE, the relay client's committed document, until 2026-10-19. documentShell
     now REFUSES a body that writes one. (NO BACKTICKS ABOVE: this comment is inside the page's own
     template literal, where one ends the string and makes the rest unparseable.) -->
<script type="module"></script>`,
});
