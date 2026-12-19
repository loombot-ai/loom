// The markup both pages are built from: the panel's ONE definition (panelHtml, which each page opens with
// its own link, or none) and the conversation page's document, PAGE.
//
// Its own file for the reason every literal in this directory has one: a page's source is a template literal,
// and a stray backtick or ${ in it ends the string and makes everything after it unparseable. Split out of
// web.ts on 2026-09-30. WHAT THIS FILE NO LONGER HOLDS (2026-10-15) is the page's SCRIPT: the client's code
// is real modules under client/, and this document carries an empty `<script>` element that
// `loombot/page_assets.ts` turns into a `<script src>`. web.ts re-exports what this file defines.
import { SHEET_HREF } from "../shared/sheets.ts";
import { ACCOUNT_SLOT, accountBlock } from "../shared/account_line.ts";
import { GEAR_MARK, PLUS_MARK } from "./row_icons.ts";
import { menuMark } from "../shared/brand_icon.ts";
import { documentShell } from "../shared/document_shell.ts";
import { SETTINGS_PAGE_SLOT } from "../shared/settings_view.ts";
// KATEX IS NOT IN THIS DOCUMENT, and that is the change of 2026-10-14. It used to be interpolated into the
// script below, as a FILE read by `web_katex_js.ts`: the library and the page's own code rode in ONE URL
// that a phone fetched again whenever a line of the page changed. It is a file of its own now, built into
// the artifact and written into the document AHEAD of this script by `page_assets.ts` (its `BEFORE`, which
// says why the order is load-bearing). The math branch in PAGE_JS reads the global that file defines.
//
// THE SIZE OF WHAT MOVED, re-measured 2026-10-15 from `loombot/page_assets.json`: `libs.katex.asset.text` is
// 273,596 characters and `scripts.session.release.text` is 81,625 — the library is more than three times
// the page's own code, and it is no longer in the URL that code changes. The move itself, from the same
// artifact (`scripts.session.release.text`): 341,056 bytes at `ddda062^` with the library in it, 80,584 at
// `ddda062`, which is the commit that took it out.

/** The page as authored. No framework: a second renderer should not need a toolchain to write one. */
/**
 * The page loombot serves for one SESSION, at `/session/<id>`.
 *
 * ONE string for every session, and exported rather than duplicated: a second copy of the renderer is a
 * second account of a conversation, and the two would drift. (It was also the page `loom --serve` mounted
 * at `/`, which is what "shared by two binaries" used to mean here; that flag is gone and the argument
 * against a second copy is not.)
 *
 * It derives its WebSocket path from location.pathname, so the same HTML works for any `/session/<id>` with no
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
 * THE PANEL, one definition for every page loombot serves.
 *
 * The session list on `/` and the list on `/session/<id>` are THE SAME LIST, so its markup is defined once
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
 * settings sheet is in THIS document, over this panel, and its door is one anchor to the `#settings`
 * FRAGMENT on every address the document answers. So the parameter that chose between the three is gone
 * rather than left at its default.
 *
 * AND THE MARKUP DRAWS THAT FRAGMENT ITSELF SINCE 2026-12-07 (card t20261207-152717-c152). It used to draw
 * `SEAM.SETTINGS_PATH` and `client/panel.js` overwrote it at load, which left the real `/settings` address
 * with ONE reader: a page whose script never runs - a reader this product does not design for (the owner:
 * `我现在只是在已有的 href 上加 hash tag，并没有一个 /settings 的 url 啊`). So the anchor names the fragment,
 * and no host has to answer `/settings` for the drawer's row. THE MACHINE'S HOST STILL ANSWERS IT: `loombot`
 * serves `/settings`, `/settings/models` and `/settings/devices` (`loombot/routes.ts`) for a person who types
 * or pastes one. THE RELAY ANSWERS NONE OF THEM - its `index.ts` branch, its `run_worker_first` entry and its
 * `routing.ts` re-export were DELETED rather than redirected (`apps/loom-relay/AGENT.md` has the argument).
 *
 * NO `data-open` AND NO BANNER: the phone's list is a DRAWER on `body[data-drawer="open"]` (SHELL_CSS), the
 * same attribute the conversation page's phone layout uses, so the panel carries no state of its own and
 * means the same thing at every width.
 *
 * Two nested divs close at the end on purpose: `#panel` and `#wsbody`, exactly as they nest on the
 * conversation page, because `#wsbody` is what the panel's own code clears and redraws.
 */
export const panelHtml = (openLink: string) => {
  // THE SETTINGS ROW, AND IT IS AN ANCHOR: its `href` is the `#settings` FRAGMENT - the same attribute
  // `client/panel.js` sets at load - so a press stays on this page, with no navigation and no socket dropped.
  // THE MARKUP NAMES THE FRAGMENT ITSELF SINCE 2026-12-07 (card t20261207-152717-c152); before that it drew
  // `/settings`, an address BOTH hosts answered for the benefit of a page whose script never runs. An anchor
  // rather than a button, so cmd-click, middle-click and 'copy link address' still give a person something to
  // paste.
  // It carries the same class the `new session…` link does, which is what makes the drawer's two controls one
  // shape at one width with one gap.
  // **THE ROW IS `Settings ›` AND ITS LABEL IS NOT THE STATE** (the owner, 2026-11-24). It was the model chip:
  // a label reading `model: claude-sonnet-5-5`, or `add model` until one resolved, which made the drawer's
  // first control say what it happened to hold rather than where it goes. It goes to the settings page, whose
  // first block is the model - one press away, on this page.
  //
  // NO TITLE AND NO ARIA-LABEL: the visible word IS the label, and a tooltip that repeats it - or explains it
  // - is the sentence the owner struck from every other row of this panel ("no sentence that explains a
  // label underneath it"). What the page holds is what pressing it shows.
  //
  // **AND PRESSING IT OPENS A PAGE OF ITS OWN, NOT A PAGE IN THE DRAWER** (the owner, 2026-11-25: "Setting怎么全到
  // 侧边栏了?这太挤了,不是我的意思" - the first version put the whole settings page in the sidebar's 390-px column
  // and he could not read it). `#settingspage` is a TOP-LEVEL view: it is inserted where SETTINGS_PAGE_SLOT is,
  // which is OUTSIDE `#panel` and last in the body, so it paints over the drawer, the app and the top row with no
  // z-index (this page sets z-index nowhere - document order decides). Opening it CLOSES the drawer, and
  // the app bar's `close` returns to the session view; the page's markup is `shared/settings_view.ts`, inserted by each
  // build - the machine's carries the devices and the traces switch, the edge's neither.
  // **THIS ROW RESERVES NO CELL: ITS WORD STARTS AT THE ROW'S OWN PADDING** (the owner, twice - a cell a row does
  // not fill is an indent, and two of the drawer's three rows never filled one). The word is still its own span,
  // `rowtext`, so the three rows' text is one column the stylesheet and the gates can name (see `#panel .open`).
  // **AND NO CHEVRON, ON THIS ROW OR ANY OTHER** (the owner, 2026-11-26: "setting 还是有个代表抽屉的箭头。不需要了吧?"
  // - and he is right): inside the drawer EVERY row's press leaves the drawer, so a `›` on one of them cannot
  // distinguish it from its neighbours - it only makes `Settings` look like a different KIND of row. Three rows, one
  // shape, and nothing at the right of any of them.
  // **AND IT LEADS WITH A GEAR** (the owner, 2026-12-02): every boxed row of this drawer leads with a mark in the
  // same place, so the three words start at one x and the column reads as one column. The gear is `./row_icons.ts`'s,
  // the same box and stroke as the machine's phone and the plus below it, and it is `aria-hidden`: the word beside it
  // already says what the row is.
  const settings = '<a id="provbtn" class="open" href="#settings">' +
    '<span class="rowtext">' + GEAR_MARK + "Settings</span></a>";
  return `<div id="panel">
<div id="panelroot">
<!-- THE DRAWER'S OWN PAGE. The settings page is a SIBLING, not a sheet over it: pressing Settings
     shows one and hides the other, and the page's own back control swaps them back (client/panel.js
     settingsShow / settingsBack). -->
<!-- **REMOTE ACCESS IS THE FIRST ROW, ABOVE THE LIST** (the owner, 2026-11-24). His reason, in his words:
     it is the most important way to get a person to create an account, so it must not be buried between a
     model chip and the list. It is an ENTRY and not a setting, so it stays outside the settings sheet.
     THE WORDS ARE THE SERVER'S (page_assets.ts fills this slot as the page is served), and its three states
     are 'shared/account_line.ts''s: an invitation, 'loom online' with 'Disable remote access', or
     'loom offline' with the press that turns it back on. The row is a form where it has a press, because a
     press there is a NAVIGATION answered by a 303 and no page needs a script of its own to bind or unbind. -->
<div id="account">
${accountBlock(ACCOUNT_SLOT)}
</div>
<!-- THE SETTINGS ROW, second, and it is the model chip renamed: what it says is where it GOES. The picker
     moved one level in - the page's own first block is 'model' - so the sidebar no longer names the model,
     and a person who wants to know which one it is presses the row that changes it.
     **AND THERE IS NO LOOSE SENTENCE UNDER IT** (the owner, 2026-11-25): '#provhint' was a bare line floating
     between this row and SESSIONS - "No model is configured yet, and a new session needs one" - with no label
     over it, which reads as junk to anybody who did not write it. The page this row opens says the same thing
     INSIDE its model block, under the block's own label, next to the form that fixes it; here the row appears
     and sells itself, and the two rows above SESSIONS are a pair with nothing loose between them. -->
${settings}
<!-- THE HEADING, THEN THE ROWS. It was ABOVE the account row and the model chip, which put two controls a
     person reads on every page under a title that names neither. -->
<h2>sessions</h2>
<div id="wsbody"><div id="wslist"></div>
<div id="panelmsg"></div>
${openLink}</div>
</div>
</div>
<!-- **THE SETTINGS PAGE, AT THE TOP LEVEL OF THE DOCUMENT AND AFTER THE PANEL** (the owner, 2026-11-25). Outside
     #panel because it is not a page in the drawer: it is the screen, at the viewport's own width, and the drawer
     closes when it opens. LAST IN THE BODY, which is what puts it over the drawer, the app panel and the top row
     without a z-index anywhere (the comment above #appmenu says why this page has none). -->
${SETTINGS_PAGE_SLOT}`;
};

export const PAGE = documentShell({
  title: "loom",
  // **THE PANEL IS TWO SHEETS AND ONE LINK EACH** (2026-12-05): `product.css` is the vocabulary every page
  // draws its rows with and `panel.css` is the shell this one sits in. They are separate files so a page that
  // wants a row does not inherit `body { display: grid; overflow: hidden }`, and so a browser caches each.
  cssHref: [SHEET_HREF.product, SHEET_HREF.panel],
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
<!-- **THE ACTION SLOT: ONE POSITION, AND THE VIEW DECIDES WHAT IS IN IT** (the owner, 2026-11-25). This bar is the
     APP'S bar - the mark at the left, one action at the right - and it is the SAME markup and the SAME CSS on every
     screen. The settings page does not draw a bar that looks like this one; it puts its own action in this slot and
     says what it is in the content below. body[data-view="settings"], written by client/panel.js settingsShow,
     is the whole switch, and SHELL_CSS decides which of the two controls is in the slot.
     THE SESSION VIEW'S ACTION IS THE APPS ONE, and the reason it is ONE button and not a tab per app is width: on
     a phone the strip scrolls and the controls sit at the edge of a row that has already run out of room, and one
     button whatever the number (Xiaohu, 2026-09-30) NAMES the app on screen - so the row still answers "what am I
     looking at" without being opened. #tabs and #appclose keep their ids and their behaviour: a row of apps, and a
     button that hides the panel. Only where they live changed. -->
<span id="topaction">
<button id="appmenubtn" class="topbtn" type="button" aria-haspopup="true" aria-expanded="false"
  aria-controls="appmenu" title="Apps" aria-label="Apps"><span id="appmenulabel">Apps</span><span
  id="appmenucaret" aria-hidden="true">▾</span></button>
<!-- **AND THE SETTINGS PAGE'S ACTION, IN THE SAME SLOT AND THE SAME .topbtn BOX**: close returns to the session
     view - the same act a back control would do, in the position the owner asked for (2026-11-25: the way out
     lives in the bar's action slot). It is not a second bar and not a lookalike: the page below it is the content,
     and its own heading says settings. Shown by the one rule that says which view is up. -->
<button id="settingsclose" class="topbtn" type="button" title="Close settings"
  aria-label="Close settings">close</button>
</span>
</div>
<!-- **THE WELCOME, AND IT IS THE PICKER'S — ALWAYS, NOT AN EMPTY STATE** (Xiaohu, 2026-10-22: "Clicking
     new session should go to the home page, and it should show the welcome message whether or not there are
     other sessions"). / on a machine and the edge's /client/ are ONE document with no session in it, so the
     greeting belongs where that document draws its new-session state and not in a second page — which is
     where these pieces came from (loombot/home_page.ts, deleted at 4ddf8db).

     WHAT A PERSON READS IN IT IS DRAWN, NOT SHIPPED (card t20261207-002211-b709, 2026-12-06): the mark, the
     h1, the two sentences and the sessions a person can walk back into (#welcomelist, card
     t20261123-213253-de24) are all drawn by the page script (client/panel.js drawWelcome). A document may carry what NEVER changes -
     a container, an id, a label - and every word here changes with the state or is copy somebody will edit, so
     the document carries the containers and the script carries the words. The ids and the nesting stay: a
     stylesheet and a rig name them.

     #welcomelist SHIPS EMPTY AND IS FILLED BY THE PAGE SCRIPT, for the reason the greeting ships hidden:
     the rows are the panel's own, written from the rows the server already inlined into this page
     (PANEL_BOOT, loombot/page_boot.ts), so nothing here is a second fetch and nothing here is a second row.
     It is empty in the markup because the document is served to every page: what may go in it is a fact
     about the rows, and a document cannot know them.

     HIDDEN IN THE MARKUP, AND THE PAGE SCRIPT IS WHAT SHOWS IT (client/conversation.js: one line,
     welcome.hidden = HERE !== "new"). It cannot be decided here, because the edge serves ONE file at /,
     /client/ and /session/<id> (tools/client_build.ts) and so cannot tell a picker request from a session's: the
     difference is the PATH, which is what says the document is a picker. AND IT IS NOT AN EMPTY STATE —
     whether it SHOWS is the path and never the row count, so it is here with zero rows and with twenty, and
     tests/loombot_routes_test.ts asserts it at both counts so a later tidy-up cannot make it conditional.
     THE COUNT DECIDES ITS CONTENT AND NOT ITS EXISTENCE: #welcomelist inside it offers the sessions that
     are up, or the recent ones, and says nothing at all on a machine nobody has used yet.
     #welcome carries no author display rule, so the user agent's own [hidden] { display:none } is the whole
     of what hides it (tests/hidden_attribute_pages_test.ts says why that is worth a note). -->
<div id="welcome" hidden><div class="inner"><section class="welcome">
<!-- **THE GREETING IS A CONTAINER, AND ITS WORDS ARE THE PAGE SCRIPT'S** (card t20261207-002211-b709,
     2026-12-06). The mark, the h1 and the two sentences used to be written here; client/panel.js drawWelcome
     writes them now, for the same reason it writes the list under them: this document is served to every page
     (tools/client_build.ts - /, /client/ and /session/<id> are ONE file), and a document may carry only
     what NEVER changes. A heading is not that: it is copy, and copy belongs where the rest of the page's copy
     is. THE IDS AND THE NESTING STAY, because a stylesheet and a rig name them (#welcome, .inner,
     .welcome, and the #welcomerecent card below).

     WHAT THE SCRIPT WRITES, AND WHY EACH PIECE IS ITS:
       * THE MARK AND THE H1 - navMark() (shared/brand_icon.ts) and "welcome to loom". navMark() and not the
         top row's control mark: this one is painted for a DOCUMENT, in currentColor, so it takes the h1's
         colour and is visible in both themes.
       * #welcomewhere - WHERE THE REST OF IT IS: settings, and the WHOLE list of sessions. **"ALL" IS
         LOAD-BEARING** (the owner, 2026-11-24): the rows below are a shortcut of at most five, the sidebar's
         list is the complete one. It names a place and a thing the page draws, and the mark is at the TOP LEFT
         (measured: #menu sits at x 12..52 on a 390px screen) - the sentence says the corner that is true.
       * #welcomewhat - WHAT TO DO, the ONE line that changes with the page's state: with rows, "or continue a
         session below"; with none, "to start a session".
     NOTHING IS SHIPPED IN THEM, AND THAT IS THE CHANGE OF 2026-12-06: they arrive EMPTY, and a page whose
     script never ran says nothing here rather than "loading…" - a word that hid the failure it was standing
     in for (client/platform.relay.js records the production page that sat at "loading…" with its account
     line still the built one).

     THE GREETING IS THE PICKER'S - ALWAYS, NOT AN EMPTY STATE (Xiaohu, 2026-10-22: "Clicking new session
     should go to the home page, and it should show the welcome message whether or not there are other
     sessions"). HIDDEN IN THE MARKUP, AND THE PAGE SCRIPT IS WHAT SHOWS IT (client/conversation.js: one line,
     welcome.hidden = HERE !== "new"), because the edge serves ONE file at /, /client/ and /session/<id> and so
     cannot tell a picker request from a session's: the difference is the PATH. AND IT IS NOT AN EMPTY STATE -
     whether it SHOWS is the path and never the row count, so it is here with zero rows and with twenty, and
     tests/loombot_routes_test.ts asserts it at both counts so a later tidy-up cannot make it conditional.
     #welcome carries no author display rule, so the user agent's own [hidden] { display:none } is the whole of
     what hides it (tests/hidden_attribute_pages_test.ts says why that is worth a note). -->
<h1><span class="mark"></span></h1>
<p id="welcomewhere"></p>
<p id="welcomewhat"></p>
</section>
<!-- **AND THE LIST IS A CARD OF ITS OWN** (the owner, 2026-11-24): the rows read as their own thing rather
     than as a footnote inside the greeting. Same width and the page's own gap between them (both are
     .welcome, so .welcome's own margin-bottom is the gap), and NOTHING AT ALL when there is nothing to
     offer — the card ships hidden and the page script shows it with the first row, so a machine nobody has
     used yet gets one card and no empty box.
     THE COPY'S "below" STILL HOLDS: this card is below that one.
     #welcomelist ITSELF IS EMPTY UNTIL THE PAGE SCRIPT FILLS IT: the rows are the panel's own, drawn from
     the rows the server wrote into this page (PANEL_BOOT), with a heading a person would say out loud. -->
<section id="welcomerecent" class="welcome" hidden>
<div id="welcomelist"></div>
</section>
</div></div>
<div id="log"></div>
<div id="bar">
  <!-- THE STATUS ROW: the context reading, then the agent count. The count is a FOCUSABLE element carrying
       its card, so the card opens on hover AND on keyboard focus (Tab), the way the composer buttons do;
       a native title tooltip could not align the card's columns and truncates on some platforms. -->
  <!-- **#status SHIPS EMPTY, AND THE WORD IN IT IS THE SCRIPT'S** (card t20261207-002211-b709, 2026-12-06).
       It used to ship "loading…", on the argument that a module which never arrived would then be visible as
       text that never changes. MEASURED, THAT ARGUMENT FAILED: client/platform.relay.js records the
       production page that sat at "loading…" with its account line still the built one - the word did not
       mark the failure, it HID it, because it is the word a working page shows for a moment too. A page whose
       script never ran should look broken, and an empty #status over a composer is what broken looks like.
       THE SCRIPT WRITES IT ON ITS FIRST CONNECTION ATTEMPT (client/conversation.js: connecting…, or the
       sentence the platform has already concluded). THE ROW STILL DOES NOT COLLAPSE: the :has() rule below
       hides it only when #status, #agents AND #ctx are all empty, and the composer row is not this element.
       A second classic script watching for the module's absence was rejected - the page's ONE script is a
       module by design, and web_test.ts fails the build if a second one appears. -->
  <!-- THREE PARTS, ONE ORDER: what the root is doing, the agent count, the context reading (Xiaohu,
       2026-10-09: the count belongs BEFORE ctx). They are separate elements because the ORDER is a design
       decision and the separators between them are CSS, so a part with nothing to say leaves no dot behind.
       A FOURTH PART WAS HERE FOR A DAY: the app socket's refusal count, in an element of its own. Xiaohu had
       it taken off the row on 2026-10-10 - there is no need for "4 refused" on the bar - and a refusal is
       read where it happens instead: one line on loombot's log per refusal (loombot/admissions.ts), while the
       count itself still crosses in the frame (routes.ts), which is where that number belongs. -->
  <div id="statusrow"><div id="status" tabindex="0" aria-describedby="statuscard"></div><div id="statuscard"
    role="tooltip"></div><div id="agents" tabindex="0" aria-describedby="agentcard"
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
  <!-- SANDBOX: THERE IS NONE, AND THAT IS SAID HERE RATHER THAN LEFT AS A GAP (2026-11-06). Until this
      date the page script (client/conversation.js makeFrame) built every app frame with
      sandbox="allow-scripts allow-forms allow-same-origin allow-downloads", and Chrome said what that
      adds up to on the owner's console at EVERY app open: an iframe with both allow-scripts and
      allow-same-origin can escape its sandboxing.

      MEASURED, headless Chrome, the repo's own driver, from inside a frame carrying exactly that
      attribute: parent.document.body.textContent returned the panel's own text, and
      frameElement.removeAttribute("sandbox") succeeded -- on the frame's next load the document carried
      NO sandbox and behaved identically. So the token list bought four accident-guards (a top-level
      navigation, a popup, a modal, a plugin) and no protection against an app that meant it.

      WHY NOT THE REAL ONE. Isolation means dropping same-origin, and the same run shows what an app loses
      -- four things it uses today:

        document.cookie      "sid=abc" readable inside the frame today; a SecurityError without it
        localStorage         the page contract's storage-backed read (rule 8); a SecurityError without it
        its own data fetch   200 today for the one fetch to __event under the app's address; an opaque
                             origin makes it a CORS request with Origin: null, and loombot serves no
                             Access-Control-Allow-Origin, so it is a TypeError
        this panel's reads    frameIsHome in conversation.js reads contentWindow.location.pathname; a
                             SecurityError across an opaque frame, and the tab that is the way home is
                             built on it

      Replacing those four is a postMessage handshake per capability plus CORS on every app route -- the app
      platform rewritten, not a flag flipped. So an app frame is FIRST-PARTY CONTENT: its bytes were handed
      to loombot by an MCP server this session's own agent started, and there is no isolation between it and
      this page, by design. What IS load-bearing, and is unaffected: an app is a separate DOCUMENT, so
      model-authored markup never enters this one and can never reach the transcript renderer (web_test.ts
      fails the build if this page ever builds markup from model output).

      THE ONE REMAINING STEP, tracked and not done here: serve an app from ITS OWN ORIGIN -- same-origin
      behaviour inside it, the minted page token as its only capability, and this session's cookie no
      longer something it can carry. The page token was the first half of that (registered.ts, routes.ts
      appPageSnippet, presented by the page as ?cred=), which is why the step is a configuration change
      rather than a rewrite of every app. -->
  <!-- ONE FRAME PER OPEN APP, CREATED ON FIRST OPEN AND KEPT (card t20261025-165029-f0bb): this is the
       CONTAINER they live in, and the page script (client/conversation.js openApp) builds one iframe per
       app inside it -- six at most, the least-recently-SHOWN evicted, and an eviction a real unload. A
       switch swaps which frame is displayed and never re-points one, so a switch is neither a reload nor a
       refetch: each frame keeps its own document, its own storage-backed read (the page contract, rule 8)
       and its own version stamp, and a hidden frame is still told loom/app-changed, which is what makes
       coming back instant and current at once. -->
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
     It was the menu's way OUT of the frame, and the one that is left is a cmd-click on a tab row
     (tabEl leaves a modified click to the browser on purpose), so nothing in the menu replaces it: a URL
     is not a file in this workspace, this panel opens the apps registered on it, and what a URL is gets
     said by the app that draws one. -->
</div>
<!-- THE SESSION LIST: a column on a desktop, a drawer on a phone (CSS above). After #app and #scrim on
     purpose, so on a phone it paints over both with no z-index.
     THE MARKUP IS panelHtml's, the same one the home page interpolates; the link it opens with (which is
     how you get back to the picker) is the one part the home page does not get, because there it would
     point at the page you are standing on. -->
${
    panelHtml(
      // **AND THE PLUS IS THE THIRD MARK** (the owner, 2026-12-02): `new session…` is the row that ADDS something,
      // so it leads with the plus - one drawing, one size, one stroke, in the same cell as the gear above it.
      '<a id="newsession" class="open" href="/"><span class="rowtext">' + PLUS_MARK +
        "new session…</span></a>",
    )
  }
<!-- THE SCRIPT ELEMENT IS A SEAM NOW AND NOT A PLACE FOR CODE (2026-10-15). This page's script is a
     module under client/ (client/pages/session.js); the build bundles it into /assets/<name>.<hash>.js,
     and loombot/page_assets.ts replaces this element with a script src that keeps these attributes.
     tools/page_build.ts REFUSES a document that has a script of its own, so this can only ever be the
     empty one: the panel, the composer and this page's own lines are that module's business.
     AND THE TAIL IS NOT HERE EITHER: documentShell closes the body and the document, and a second
     </body></html> on this line is what shipped 14 doubled bytes into loombot/page_assets.json and,
     through this same PAGE, the relay client's committed document, until 2026-10-19. documentShell
     now REFUSES a body that writes one. (NO BACKTICKS ABOVE: this comment is inside the page's own
     template literal, where one ends the string and makes the rest unparseable.) -->
<script type="module"></script>`,
});
