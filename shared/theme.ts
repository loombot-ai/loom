/**
 * LOOMBOT'S PALETTE, in ONE place, and the stylesheet every other surface gets it from.
 *
 * IT WAS COPIED THREE TIMES (the panel in web.ts, the home page in serve.ts, the door in auth.ts)
 * and a fourth time, with its own hex codes and its own guess at the theme, in a shipped APP. Three of
 * those copies agreed by luck; the app's did not, and Xiaohu got a dark file viewer inside a light loombot.
 * So the palette lives here, is INLINED into loombot's own pages, and is SERVED at /theme.css so an app
 * opts in with one line:
 *
 *     <link rel="stylesheet" href="/theme.css">
 *
 * That one line works in BOTH places an app page is opened: inside the panel's iframe, and in a
 * standalone tab from the URL workers.viewer.show() hands back. It is a stylesheet and not a message into the frame,
 * because a message arrives AFTER first paint (a flash of the wrong colours) and never arrives at all in
 * a standalone tab. The route is answered BEFORE the cookie gate: a colour is not a secret, and the
 * login page needs it before any session exists.
 *
 * WHY AN APP MUST NOT GUESS, measured 2026-09-24 in the Firefox on this laptop with the OS in LIGHT mode:
 * a nested document's preferred colour scheme is its EMBEDDER'S USED colour scheme (Media Queries 5), so
 * the panel's iframe asked Firefox for prefers-color-scheme and was told DARK while the panel around it
 * was light. loombot had brought that on itself with a stray :root { color-scheme: dark } fifty lines under
 * its own color-scheme: dark light -- one declaration saying the page is dark-only while the rules above
 * it painted it light. That line is gone (and its twin in serve.ts with it), which is the whole colour
 * change in this commit: no hex moved. Chromium does not propagate the preference at all, which is why
 * the mismatch could not be reproduced from the code in one browser and reproduced instantly in another.
 *
 * So: loombot declares the scheme honestly, once, here; every surface inherits both the declaration and the
 * variables from this string; and an app that links it CANNOT disagree with the panel, in either browser.
 * Do not add a toggle or a stored preference -- see the note on the drawer's state in client/panel.js
 * (nothing about it is persisted, deliberately).
 */
export const THEME_CSS =
  `/* loombot's palette -- one source of truth, shared/theme.ts. Served at /theme.css for apps to link. */
:root {
  color-scheme: dark light;
  /* THE CONTENT LANE: one number, spent by .inner, #row, #chips, #composermsg/#startmsg and #statusrow in
     web_shell_css.ts. It used to be written out at every one of those, which is a set that has to move
     together and nothing made it. The file viewer is its own DOCUMENT in the app frame and inherits no
     custom property from here, so it spends the same number with a comment naming this one (2026-10-15). */
  --lane: 900px;
  --bg: #11131a;
  --fg: #dde;
  --panel: #181b24;
  --line: #2a2f3a;
  --line-hover: #456;
  --dim: #667;
  --dim2: #778;
  --head: #889;
  --ok: #6a6;
  --busy: #da6;
  --you: #8bd;
  --you-tag: #456;
  --agent-tag: #465;
  --notice: #b95;
  --danger-bg: #332a2a;
  --danger-fg: #c99;
  --img-line: #333;
  /* Token colours for code blocks. Same variable trick as everything else here, so the light block below
     themes them without a second rule. */
  /* The user's turn gets a band, like the CLI's ansi 48;5;238. */
  --you-bg: #22262e;
  /* THREE SIZES FOR TEXT, audited 2026-09-01 (web_shell_css.ts carries the reasoning): 16px is what you READ
     and TYPE, 14px is the chrome you OPERATE, 12px is deliberately de-emphasised. In the palette because it
     belongs to the same promise the colours make -- an app that links this sheet CANNOT disagree with the
     panel around it, which is how one shipped app once painted itself dark inside a light loombot.

     2026-10-05: a FOURTH name (--fs-readout, 21px) existed here for exactly one day, for the pairing code's
     readout - the element it styled was deleted with the pairing panel (POST /pair, the QR, 'show a code',
     d679ecb) and a tier nothing spends is not a tier. The paragraph that earned it is in the history of this
     file, not here: a name without a consumer is the drift the audit below is for. */
  --fs-body: 16px;
  --fs-ui: 14px;
  --fs-meta: 12px;
  /* THE SPACE BETWEEN TWO ICON BUTTONS, and it is the SAME fault as the button's own radius, one level up:
     two pages each wrote their own (0.75rem here on the board, 0.4rem in the viewer -- 12px against 6.4px,
     four buttons of the same size in two strips that are visibly not the same strip), and it was reported
     from the two pages side by side (2026-10-09). The board's 0.75rem is the one kept, by the precedent
     written into .loom-icon below: the board is the page the viewer was asked to align with. It is also
     --sp-3 exactly (web_shell_css.ts), so no new number was invented -- but the scale is NOT published to
     the app pages this sheet is served to, so the NAME has to be, and .loom-icons below is what spends it.
     A name needs a consumer: if the strip rule ever goes, this goes with it. */
  --icon-gap: 0.75rem;
  --str: #9c9;
  --kw: #c9a;
  --num: #d9a;
  --fn: #9bd;
}
/* LIGHT. Not a second stylesheet: the same variables, so any rule added later themes itself. */
@media (prefers-color-scheme: light) {
  :root {
    --lane: 900px; // the same name the dark default defines: the lane is not a colour
    /* THE THREE SIZES ARE NOT A COLOUR and do not change with the scheme -- they are repeated here because
       tests/app_viewer_test.ts holds every published name to appearing in BOTH blocks, the rule that stops a
       colour being defined in one scheme only, and an exemption for sizes is exactly where a colour would
       later hide. */
    --fs-body: 16px;
    --fs-ui: 14px;
    --fs-meta: 12px;
    --icon-gap: 0.75rem;
    --bg: #fbfbfd;
    --fg: #1a1d24;
    --panel: #f2f3f7;
    --line: #d4d7e0;
    --line-hover: #99a;
    --dim: #6b7180;
    --dim2: #5a6070;
    --head: #555c6b;
    --ok: #2a7a2a;
    --busy: #9a5b00;
    --you: #1c5fa8;
    --you-tag: #8a93a5;
    --agent-tag: #5a8a5a;
    --notice: #8a5a00;
    --danger-bg: #f7e8e8;
    --danger-fg: #a33;
    --img-line: #ccd;
    --you-bg: #eceef4;
    --str: #0a7;
    --kw: #a05;
    --num: #b60;
    --fn: #05a;
  }
}

/* THE STRIP OF ICON BUTTONS: the space between them comes from HERE -- from these two declarations and from
   nowhere else. THE DRIFT, measured on both pages in a real browser 2026-10-09: the board's .icons carried
   "gap: 0.75rem" and the viewer's #actions carried "gap: 0.4rem", one declaration per page, exactly the
   shape the button's own radius had (6px and 4px) until that was collected one level down. Two numbers kept
   in step by discipline drift; a number that exists once cannot drift from itself. A strip that looks like
   every other strip names this class and writes no gap of its own -- tests/app_icon_test.ts reads each
   page's own sheet and fails a rule on the strip's element that declares a gap or a margin.

   THE ALIGNMENT IS NOT HERE, deliberately: the board pushes its strip right with a heading that takes the
   slack (flex:1), the viewer with margin-left:auto. Those are two legitimate ways to reach the same right
   edge -- layout, not the space INSIDE the strip -- and the page keeps them.

   The gap below is the button's own measurement rather than a step of the page rhythm: the same family as
   the 40px button and its 20px glyph, and it cannot be var(--sp-3), because this sheet is ALSO served on
   its own to app pages, whose documents have no scale to spend. sp-keep */
.loom-icons {
  display: flex;
  gap: var(--icon-gap);
}
/* THE ICON BUTTON, and it is the ONE piece of chrome here rather than a layout: a glyph button is a
   DECISION (40 x 40 CSS px is the hit target on a phone, 20 px of glyph inside, stroked in the text
   colour), and a decision copied per page is the drift this whole file exists to stop -- the palette was
   copied four times and one copy disagreed. Two shipped app pages had their own copy of this rule and a
   third was written by hand before anyone looked, which is how a product stops looking like one product.
   PREFIXED, because pages we do not own link this sheet: the bare class name is a name an app may already use, and a
   collision here is a specificity fight nobody can debug from the app's side.

   The markup it expects is a button carrying this class and holding ONE 24x24 svg whose paths are stroked:
   that is what makes the glyph the same everywhere. Written in prose rather than as a tag, on purpose --
   this sheet is INLINED into loombot's own pages, so a real element in here would become dead markup inside
   those pages' own style element, shipped to every one of them and read by none. What a loombot response is
   held to says NOTHING about drawing: the live PAIRING CODE appears in no usable form in anything a caller
   can read, and that is the whole rule (noCodeIn, tests/pair_code_guard.ts). An svg in a response WAS
   refused once, as a proxy for "no QR carrying a code" -- and there has been no QR since 2026-10-05
   (Xiaohu). No test looks for the tag now, so this paragraph stays prose for the bytes: it describes the
   markup a page builds, it is not markup.
   An app page that keeps its own layout and takes only this is the intended use: no layout, no colour and
   no button face here -- those stay the page's, which is why this is four properties and a glyph. */
.loom-icon {
  width: 40px;
  height: 40px;
  padding: 0;
  display: grid;
  place-items: center;
  /* THE FACE TOO, and not only the geometry: the two app pages had 6px and 4px of radius here, which is the
     same drift one level down -- two buttons of the same size that are visibly not the same button. The
     board's radius is the one kept, because it is the page the viewer was asked to match. */
  color: var(--fg);
  background: var(--panel);
  border: 1px solid var(--line);
  border-radius: 6px;
  cursor: pointer;
}
.loom-icon:hover {
  border-color: var(--line-hover);
}
.loom-icon svg {
  width: 20px;
  height: 20px;
  fill: none;
  stroke: currentColor;
  stroke-width: 2;
  stroke-linecap: round;
  stroke-linejoin: round;
  pointer-events: none;
}
/* THE APP MENU: a SET OF ACTIONS BEHIND ONE BUTTON, and it is here for the same reason the strip above is.
   A page about to grow a menu had four buttons in its header; loombot's own two menus then disagreed with each
   other about what a panel looks like (the Apps menu: one rounded box with plain rows; the agent menu: every
   row its own bordered box), and the third would have picked one at random. So the PANEL is settled here:
   ONE border on the panel, PLAIN ROWS inside it, and hover/focus as the affordance. A bordered row inside a
   bordered panel is a box in a box, and it makes a four-item menu read as four buttons.

   THREE MENUS WEAR IT NOW, AND THAT IS THE POINT (the card filed 2026-10-21: three dropdowns, three designs,
   opened side by side in one browser). The app page's own header menu, loombot's Apps switcher in the top row,
   and the AGENT MENU on a workspace row: one card, ONE ROW, one spacing scale (this one -- an app page has no
   --sp rhythm to spend, so a number written here is that number everywhere), ONE way of marking the entry you
   are already on ([aria-current], below) and one separator. A fourth menu added tomorrow names
   .loom-menu-panel and inherits all of it; what a page may still write is INFORMATION and nothing else,
   which is exactly what the live dot, .danger and the current-entry marker are.

   **NO CARD ID IN THIS FILE, AND NO OTHER RUN OF SIX DIGITS.** This sheet is inlined into the pairing page,
   and a response that carries six digits in a row is refused as possibly carrying the live pairing code
   (tests/loombot_pair_code_test.ts, noCodeShapeIn). A card id begins with its date as EIGHT digits run
   together, before the first hyphen, so naming one here turns three tests red -- and the failure reads as a
   security failure rather than as a comment. Write "the card filed on <date>" instead.

   THE DISCLOSURE IS NATIVE (<details>/<summary>) so there is no menu logic to write and nothing to drift: what
   this sheet adds is the LOOK. The summary carries .loom-icon -- one button either way, so a page writes no
   second button face -- and the marker a browser draws inside a summary is taken back out below.
   THE TRIGGER IS NOT THIS FILE'S: a label with a caret and an icon button mean different things on purpose
   ('these are the things this menu names' against 'these are the actions on this row'), and both are ordinary.
   The panel is the thing that must have one look. */
.loom-menu {
  position: relative;
}
.loom-menu > summary {
  list-style: none;
  cursor: pointer;
}
.loom-menu > summary::-webkit-details-marker {
  display: none;
}
.loom-menu[open] > summary {
  border-color: var(--line-hover);
}
/* THE CARD. NO z-index, and that is a decision rather than an omission: it is a POSITIONED box, so it
   already paints over the in-flow content of whatever it is dropped into, and the two loombot pages that
   carry one now (this sheet is inlined into them) reason from "no z-index anywhere on this page" --
   document order and position decide, and tests/web_test.ts counts the zeroes. On an app page it is inside
   a positioned header, which is the stacking context that keeps it on top there. */
.loom-menu-panel {
  position: absolute;
  right: 0;
  top: calc(100% + 0.4rem);
  display: flex;
  flex-direction: column;
  min-width: 9rem;
  padding: 0.25rem;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--panel);
  box-shadow: 0 6px 20px rgba(0, 0, 0, 0.28);
  /* **A MENU NEVER GROWS PAST THE BOX IT HANGS IN** (the card filed on 2026-11-05, the app page's menu cut
     off by its frame). The panel is positioned under its own button with nothing bounding it below:
     measured in real Chrome, the app page's five-row menu is 174.4px tall under a 54.4px anchor, so any box
     shorter than 228px cuts it and the last rows are out of reach — in an app frame that box is whatever
     the window leaves. It SCROLLS instead. WHOSE ROOM IT IS: the container's, so the number is a custom
     property and never a constant here — a page with a header knows the distance from its own button to the
     bottom of its box and passes --loom-menu-room (the viewer's fitMenu). The default is no cap at all,
     which is what the three menus that live in a fixed-height bar have always had. */
  max-height: var(--loom-menu-room, none);
  overflow-y: auto;
  overscroll-behavior: contain;
}
/* THE ROW, once, for a button and for a link: an app row in the switcher is a real <a> (cmd-click puts it in
   its own tab), so the two are one face rather than two that agree by luck. A DESCENDANT combinator and not
   ">": the switcher's app rows live in #tabs, a column the page script fills, and the wrapper is what keeps
   "apps, then a rule, then the actions" one order in the document. The row draws NO border of its own -- the
   panel has the one border -- and box-sizing, because width:100% on an <a> is content-box and would hang
   1.2rem of padding out of the panel's right edge. */
.loom-menu-panel button,
.loom-menu-panel a {
  box-sizing: border-box;
  display: flex;
  align-items: center;
  gap: 0.4rem;
  width: 100%;
  margin: 0;
  padding: 0.35rem 0.6rem;
  border: 0;
  border-radius: 4px;
  background: none;
  color: var(--fg);
  font: inherit;
  text-align: left;
  white-space: nowrap;
  text-decoration: none;
  cursor: pointer;
}
.loom-menu-panel button:hover,
.loom-menu-panel button:focus-visible,
.loom-menu-panel a:hover,
.loom-menu-panel a:focus-visible {
  background: var(--line);
  /* RESTATED, and not for tidiness: the page-wide a:hover underline is a later rule of the same weight, so
     a row left to inherit it would put a line under the label the pointer is on. */
  text-decoration: none;
}
/* AN ACTION THAT CANNOT BE TAKEN IS DISABLED, AND IT STAYS IN THE LIST: inside a closed menu nothing is
   visible, so the absence of an item can no longer be the sentence -- the item is there, dimmed, and the
   reason is the page's own line in the facts group (a file shown readonly says why it cannot be edited). */
.loom-menu-panel button:disabled {
  color: var(--dim);
  background: none;
  cursor: default;
}
/* THE ENTRY YOU ARE ALREADY ON, marked ONE way for all three menus: the accent band the workspace panel and
   the app switcher both already use for "this is the current one", on the attribute a screen reader reads
   (markTabs sets aria-current on the app on screen; nothing has to keep a class in step with it). */
.loom-menu-panel [aria-current="true"] {
  background: var(--you-bg);
}
/* THE DESTRUCTIVE ROW, and it is a COLOUR rather than a box, because that is what it is: information. The
   team's warm red on the label, and the hover band the other rows have. */
.loom-menu-panel .danger {
  color: var(--danger-fg);
}
/* THE RULE between "which one" and "what you can do to it" -- one number, so the switcher's separator and
   any menu that grows later are the same line. */
.loom-menu-sep {
  height: 1px;
  margin: 0.25rem;
  border: 0;
  background: var(--line);
}
/* **A TABLE IN THE PANEL SCROLLS IN A CONTAINER OF ITS OWN, AND THIS IS THE ONE SHEET THAT SAYS SO**
   No card id here, deliberately: this sheet is INSIDE the /pairing page's bytes, and that page's test refuses
   any six-digit run in it -- a code has that shape (tests/loombot_pair_code_test.ts, its noCodeShapeIn). The
  work
   this answers: a table in the panel read bigger than the page and was cut off at its right edge, 2026-11-08.
   A table is drawn at its natural width, so a wide one runs past the column
   it sits in; a wrapper with overflow-x:auto is what turns that into something a person can read by
   scrolling a row instead of losing its right-hand cells. The scrollbar MUST be on the wrapper and never
   on the table: overflow-x on the table itself makes its rows an anonymous block box sized to the
   block's width, so the columns compress and no scrollbar ever appears -- a fix that looks like one.

   WHY HERE AND NOT IN web_shell_css.ts, where it shipped first: this string is the ONE sheet every panel
   document has. loombot's own session page interpolates it into SHELL_CSS, and an app page in the panel --
   the file viewer, the board -- is its own document and links it at /theme.css. The rule shipped in the
   session's sheet alone, so the panel's rendered markdown got no wrapper at all and a phone showed a
   table whose cells ran past the panel's edge with nothing to scroll (measured, 390x844: a 620px table
   in a 366px #view, every one of its right-hand cells off screen). ONE statement, spent by every
   document, and not a second copy in each app's page -- a second copy is a second answer to whether a
   table scrolls, which is exactly how the two came apart.

   SPENT AS RATIOS (0.75rem) rather than as a step of the spacing scale: an app page's document has no
   --sp-* names are declared in web_shell_css.ts's :root and no app page loads that sheet. Same argument
   the icon strip's --icon-gap carries above. At the body's 16px, 0.75rem IS 12px: the session page's
   table margin does not move by this.

   The table's own geometry -- width:max-content so its columns ask for what they need, and the 768px
   cap that makes a cell WRAP rather than scroll where there is room -- stays in web_shell_css.ts, because
   that cap is a judgement about the session's 900px lane and a 248px panel would only scroll further
   under it. */
.tablewrap { margin:0.75rem 0; max-width:100%; overflow-x:auto }
/* **IOS SAFARI'S TEXT INFLATION IS OFF** (2026-11-08). The owner read a table in the panel on his phone
   as the owner put it, bigger than the prose around it - and a table is exactly the block that triggers it: iOS
   Safari inflates text by default when a block is wider than its viewport, which is what a wide table is.
   Nothing here can reproduce it in headless Chrome, so the rule is stated rather than measured: 100% means
   as authored, on every panel document, and it cannot make text smaller than the sheet says. */
html { -webkit-text-size-adjust: 100%; text-size-adjust: 100% }
/* **AN INLINE CODE SPAN IS NEVER LARGER THAN THE PROSE IT SITS IN** (Xiaohu, 2026-11-08: a code fragment
   should not be bigger than the body text it sits in). It is one rule for the panel's prose EVERYWHERE
   rather than a fix inside a table cell, because the complaint is about the size a reader sees and not
   about where it was seen: a code span set ABOVE the body's size drags the line box of the WHOLE line up
   with it, so a Chinese cell beside one short token reads at the code's size. A ratio, so it cannot exceed
   the prose whatever the prose is: 0.9em of the body is 14.4px beside 16px text, and 0.9em of anything
   smaller stays smaller still. code.inline is the session's transcript span, .md code the file viewer's;
   the board's card detail names its own (loom/library/task-board/page/index.html, 0.8125rem of a 14px
   body) and is already under this. */
code.inline, .md code { font-size:0.9em }

`;
/**
 * Every variable the palette defines, read out of the CSS itself so the list cannot drift from it.
 *
 * This is what makes a rename LOUD: tests/app_viewer_test.ts checks that every var() an app page uses is
 * a name in here, so dropping or renaming one fails that test instead of silently un-theming every app.
 */
export const THEME_VARS: readonly string[] = [
  ...new Set(
    [...THEME_CSS.matchAll(/(--[a-z0-9-]+)\s*:/g)].map((m) => m[1]),
  ),
].sort();

/**
 * GET /theme.css -- the palette as a stylesheet, for a page loombot does not itself render.
 *
 * no-store for the same reason an app's own assets are no-store (see the app route in serve.ts): the
 * bytes change under a page that is already open, and a browser serving a cached palette against a
 * restarted loombot is a bug nobody would think to look for.
 */
export function themeResponse(): Response {
  return new Response(THEME_CSS, {
    headers: {
      "content-type": "text/css; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}
