import { TYPE_CSS } from "./type_scale.ts";
// The workspace panel's CSS, one string for every page loombot serves.
//
// Its own file for the reason the doc comment below gives — one implementation, because two would drift —
// plus the rule that keeps the split safe: ONE template literal per file and NOTHING after it. A stray
// backtick inside a literal runs to the end of the file, so if that literal is the last thing here, the
// only thing it can swallow is itself, and TypeScript reports the fault in THIS file. When PANEL_CSS,
// PANEL_JS and the page all shared web.ts, the same stray character produced errors in unrelated files.
/**
 * The WORKSPACE PANEL, on every page loombot serves: the conversation page, the picker at / and /settings.
 * ALL OF THOSE ARE ONE DOCUMENT NOW (2026-10-22, card t20261022-043219-09eb -- / was a page of its own until
 * it was measured dropping a pasted picture), which is why this lives here as a string and why the markup it
 * dresses is one string too: panelHtml, in web_page_html.ts.
 *
 * One implementation, because two would drift: the panel is how you read every workspace's state at a
 * glance, and a home page that said `parked` where the conversation page said `idle` would make the panel
 * the least trustworthy thing on screen. Same argument the renderer makes about a second account of a
 * transcript, one level up.
 */
export const PANEL_CSS = `${TYPE_CSS}

/* THE PANEL IS CHROME TOO, so a row's name is the size of the row's verbs: it inherited the body's 16px and
   sat beside 11px ones, which is the same step-nobody-chose the top row had. Its own meta is 12px below. */
#panel { position:fixed; left:0; top:0; bottom:0; width:248px; box-sizing:border-box; overflow-y:auto;
  font-size:var(--fs-ui);
  background:var(--panel); border-right:1px solid var(--line); padding:var(--sp-3) var(--sp-3) }
/* **THE PANEL IS HIDDEN WHILE THE SETTINGS PAGE IS UP** (the owner, 2026-11-25: the page is the screen now, not a
   page inside the drawer). The attribute alone would not do it - this rule sets no display but SHELL_CSS's phone
   block does (display:none / display:block), and an author display rule outranks the user agent's [hidden] one.
   NAMED HERE, in the sheet that owns #panel, so the drawer's three display rules and this one cannot drift. */
#panel[hidden] { display:none }
/* **THE LABEL IS A GROUP BOUNDARY, SO THE AIR IS ABOVE IT** (the owner, 2026-11-28: "Settings to SESSIONS ~18px,
   SESSIONS to the first session row ~17px", i.e. the boundary was the TIGHTEST gap on the screen). One step below
   it, to the rows it names (--sp-2, 8px); three steps above it, from the group that ended (--sp-5, 24px) - the
   largest gap in the drawer, because it is the one place where two different things meet. */
#panel h2 { margin:var(--sp-5) var(--sp-2) var(--sp-2); font-size:var(--fs-meta); letter-spacing:.08em; text-transform:uppercase;
  color:var(--head); font-weight:600 }
#panel h2 a { float:right; text-transform:none; letter-spacing:0; color:var(--dim2); text-decoration:none }
#panel h2 a:hover { color:var(--fg) }
/* THE ROW is a box holding a LINK and the row's actions as SIBLINGS — not buttons inside the link, which is
   what this panel's ancestor did (deleted in 9e059ac) and paid for with an e.preventDefault() plus an
   e.stopPropagation() on every handler, because a button inside an anchor navigates as well as acting. The
   trap is designed out rather than worked around: nothing here is inside the link but the link's own text. */
/* THE PADDING BELONGS TO THE LINK, NOT TO THE ROW — the hit area is the whole button or the button is a lie.
   Xiaohu, 2026-09-24: "to switch workspaces, i can only click the text of the item on the side bar. If I
   clicked on the black space inside a workspace button on the side bar, it doesn't work." The row owned the
   padding, the hover border and the 'here' background, while an anchor covers only its own content box — so
   the 7px/8px ring lit up on hover and then hit nothing, which is worse than a control that looks inert.

   The padding is SPLIT so the geometry is unchanged: the anchor takes the row's padding on every side - the
   strip's old margin-top is folded into the anchor's bottom, which is what makes it clickable and keeps it
   inside the same visible button - and .acts takes that padding back on its sides and its bottom, because the
   strip's own padding is what the fill below has to cover. THE NUMBERS ARE THE SPACING SCALE'S (--sp-2, since
   2026-10-05): a hand-invented 7 top / 8 sides / 6 bottom, now 8px all round - the same shape, a pixel or two
   rounder. Putting the padding back on .wsrow brings the reported bug straight
   back, and moving .acts inside the anchor would make the row swallow the action clicks — both are pinned in
   tests/loombot_panel_test.ts. */
.wsrow { padding:0; margin-bottom:var(--sp-1); border:1px solid transparent; border-radius:6px }
.wsrow:hover { border-color:var(--line-hover) }
.wsrow.here { background:var(--you-bg); border-color:var(--line-hover) }
/* THE LINE between the running group and the closed group (drawPanel draws it only when both have rows). The
   panel's own hairline colour and nothing louder: it separates, it does not announce. */
.wsgap { border-top:1px solid var(--line); margin:var(--sp-2) var(--sp-2) }
.ws { display:block; padding:var(--sp-2) var(--sp-2) var(--sp-2); color:var(--fg); text-decoration:none }
.ws .top { display:flex; align-items:baseline; gap:var(--sp-2) }
.ws .name { flex:1 1 auto; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap }
.ws .st { flex:0 0 auto; font-size:var(--fs-meta); color:var(--dim) }
.ws .about { font-size:var(--fs-meta); color:var(--dim); overflow:hidden; text-overflow:ellipsis; white-space:nowrap }
.dot { display:inline-block; width:7px; height:7px; border-radius:50%; margin-right:var(--sp-1); vertical-align:middle }
/* CLOSED is hollow, on purpose: a registered workspace with no process is not a state of the agent, it is
   the absence of one, and a filled dot would read as a fourth kind of alive. */
.dot.closed { background:transparent; box-shadow:inset 0 0 0 1px var(--dim) }
/* OPENING is a session being started by the press that is on it (client/panel.js panelWord): the ring of
   CLOSED in the busy colour, because it is neither closed nor yet running, and the row's word says the same
   thing. It lasts as long as the start does, and the row never wears it while it is running. */
.dot.opening { background:transparent; box-shadow:inset 0 0 0 1px var(--busy) }
.dot.idle { background:var(--ok) }
.dot.parked { background:var(--you) }
.dot.thinking, .dot.running { background:var(--busy) }
.dot.waiting { background:var(--notice) }
/* A LIVE agent parked by a failed turn — amber like 'waiting', not the green of 'idle': the row's word says
   which of the two it is, and 'idle' was the lie this replaces (loombot/registry.ts stalled()). */
.dot.stalled { background:var(--notice) }
.dot.stopped, .dot.failed { background:var(--danger-fg) }
/* THE LIFECYCLE CONTROLS, one strip per row. Small and dim on purpose: they are secondary to the row's own
   job, which is getting you into the workspace. The destructive one is coloured as such — and it is the only
   one that asks first. */
/* THE TRIGGER SITS ON THE RIGHT (Xiaohu asked for it there), which also puts it under the status word and
   away from the label you are aiming for when you click the row to open it. */
.acts { display:flex; gap:var(--sp-2); padding:0 var(--sp-2) var(--sp-2); justify-content:flex-end }
/* THE STRIP'S EMPTY LEFT SIDE IS PART OF THE ROW'S LINK. Xiaohu, twice: "If I clicked on the black space inside
   a workspace button on the side bar, it doesn't work" -- ac6469e moved the padding onto the anchor and left this
   26px line out, deliberately, and he hit it again the moment he restarted.

   AN IN-FLOW FLEX CHILD, not a stretched overlay, and the reason is the rule above: NO Z-INDEX EXISTS ON THIS
   PAGE (tests/web_test.ts pins it). An absolutely positioned overlay would join the positioned layer, so a LATER
   row's overlay would paint -- and hit-test -- over THIS row's open menu: the 2026-09-23 bug in a new disguise,
   and invisible to a DOM test because nothing about the markup would look wrong. A flex child cannot reach out of
   its own row. It grows into whatever the buttons leave and is the only thing between them and the row's edge.
   THE NEGATIVE MARGINS ARE THE POINT, and a real browser is what found it: a flex child cannot cover its
   PARENT'S padding, so with .acts keeping its 8px sides and 8px bottom, elementFromPoint 6px inside the strip
   still answered div.acts -- the original bug, eight pixels wide. Pulling the fill out into that padding covers
   it without moving the buttons, which .acts's own padding still positions.

   AND THE PULL IS DERIVED, NOT TYPED: calc(-1 * var(--sp-2)) is that same padding NEGATED, so the day the
   strip's padding changes the fill follows it - which is the drift the literal -7px/-8px could not survive.
   (It was a hand-matched literal until 2026-10-05, when the scale rounded the strip's bottom from 7px to 8px
   and the literal would have left a 1px strip of div.acts uncovered: the original bug, one pixel wide.) */
.acts .fill { flex:1 1 auto; align-self:stretch; margin:0 0 calc(-1 * var(--sp-2)) calc(-1 * var(--sp-2)); text-decoration:none }
/* THE STRIP'S FACE STOPS AT THE STRIP: a CHILD combinator, not a descendant one (card
   t20261021-063446-f637). These three buttons are the row's own, and the menu that opens from the same strip
   is the THEME's (shared/theme.ts, .loom-menu-panel) -- its rows are plain rows with no box of their own. A
   descendant selector reached INTO that menu and drew a bordered box round every item, which is the "every
   item sits in its own box" this card was filed about; the fix is that the strip's rule cannot reach them at
   all, rather than an override that has to win. */
.acts > .act { font:inherit; font-size:var(--fs-ui); padding:var(--sp-1) var(--sp-2); border-radius:5px; cursor:pointer;
  background:var(--bg); color:var(--dim2); border:1px solid var(--line) }
.acts > .act:hover { color:var(--fg); border-color:var(--line-hover) }
.acts > .act.danger { color:var(--danger-fg); border-color:var(--danger-bg) }
.acts > .act.danger:hover { background:var(--danger-bg); border-color:var(--danger-fg) }
/* THE MENU, and the reason it is a menu rather than three buttons: three verbs open on every row are three
   small targets per workspace, one of them destructive, in the narrowest column on the page. Behind one
   trigger a misclick costs a menu rather than a conversation, and a row is a line shorter.

   NO Z-INDEX, deliberately. The sheet has to cover the rows below it, and it already does: an absolutely
   positioned box paints in the positioned layer, above the in-flow content of later siblings, which is all a
   row is. Adding one looked necessary and would have broken two other pieces of reasoning on this page -- the
   phone bar painting over #panel, and the app panel winning because it is LAST in the body -- both of which
   hold only while nothing here has a z-index. tests/web_test.ts keeps it that way. */
.acts > .dots { line-height:1; letter-spacing:1px; padding:var(--sp-1) var(--sp-2) }
.acts > .act:disabled { opacity:.45; cursor:default }
.acts > .act:disabled:hover { color:var(--dim2); border-color:var(--line) }
/* ONLY the open row is a containing block. Making every .acts relative was the first attempt and a real
   browser showed why it is wrong: positioned boxes paint in tree order, so the NEXT row's ⋯ came out on top
   of this row's open menu, overlapping the word "clear" (photographed, 2026-09-23). Positioned only while
   open, the menu sits above the in-flow rows below it and nothing here needs a z-index.

   NOT called "open": #panel .open is the "open workspace…" button (display:block, width:100%, a border),
   it out-specifies .acts, and reusing the word silently turned the action strip into a big empty button --
   invisible to the DOM tests, obvious in a screenshot. tests/web_test.ts ties this name to the CSS. */
.acts.menuopen { position:relative }
/* Hung from the RIGHT edge, because the trigger is on the right: anchoring a menu to the far side of the
   button it belongs to reads as a menu belonging to something else.

   AND THE CARD IS THE THEME'S (card t20261021-063446-f637). What was here was the third design of the same
   control: its own background, its own border colour (--line-hover against the theme's --line), its own radius,
   its own shadow, its own gap -- and every row inside it was a BORDERED BOX with its own radius, which is what
   made this menu read as five buttons stacked rather than a list. The element names shared/theme.ts's
   .loom-menu-panel (client/panel.js, panelSheet) and this rule keeps only where it hangs. Its rows are the
   theme's rows; .danger on one of them is the warm colour delete has always had. */
.sheet { position:absolute; top:100%; right:0; margin-top:var(--sp-1) }
/* **AND IT HANGS THE OTHER WAY WHEN THERE IS NO ROOM BELOW** (the owner's phone, 2026-11-24: the last row's
   menu was drawn across the drawer's new-session button, and on a longer list its own bottom ran off the
   drawer). client/panel.js panelPlaceSheet decides; this says what "up" looks like — the mirror of the line
   above, with the gap on the other side so the menu still clears the button it belongs to.
   NOTHING HERE IS A z-index, and that is load-bearing: this file's rule is that nothing in the panel stacks
   by number (tests/web_test.ts keeps it that way), and the one z-index added in this area put a card over the
   drawer. Position was the whole problem, so position is the whole fix. */
.sheet.up { top:auto; bottom:100%; margin-top:0; margin-bottom:var(--sp-1) }
/* WHAT JUST HAPPENED, in the panel rather than in an alert(): the ancestor used alert() for failures, which
   cannot be styled, cannot be read by a test, and stops the page. This line is where an archive path goes,
   and it is the fact that makes clearing safe to offer. */
#panelmsg { font-size:var(--fs-meta); color:var(--dim); padding:var(--sp-1) var(--sp-2); overflow-wrap:anywhere }
#panelmsg.err { color:var(--danger-fg) }
#panel .none { color:var(--dim); padding:var(--sp-2) var(--sp-2); font-size:var(--fs-meta) }
/* THE TWO DOORS OF THE SIDEBAR - the model's ('add model', or 'model: <name>') and the new-session link -
   and the gap is on BOTH SIDES of each. It used to be above only, and the model door then sat flush
   against the first session row (reported 2026-10-05: the model row and the first session row touch).
   A door is a thing of its own, so it is spaced like one, whichever side of the list it is on. */
/* **THE DRAWER'S ROWS ARE ONE ROW, DRAWN THREE TIMES** (the owner, 2026-11-26). Remote access, Settings
   and new session… were three boxes drawn three ways: the phone pushed its words to ~155px while Settings' text
   started at ~110px, and new session… was CENTRED while the other two were left. THREE ROWS, THREE INSETS, TWO
   ALIGNMENTS - from one screenshot.

   THE SPEC, WHICH IS NOW WHAT A ROW IS HERE:
     - ONE BOX: the same width, the same height, the same border, the same radius - all of them this rule;
     - A RESERVED LEADING CELL on EVERY row OF THE MACHINE'S DRAWER (--rowglyph): the phone sits in it on the remote
       row, and a row with no glyph leaves it EMPTY - a span in the markup, not a nudge on the row. That is what puts
       the words of all three at one x, and it is why the slot is RESERVED rather than each row being pulled into
       line. THE PHONE'S OWN DRAWER IS THE ONE EXCEPTION, and it is '#panel:has(.acctgo)' below: nothing there leads
       with a glyph, so nothing there reserves a cell (the owner, 2026-11-27);
     - THE WORDS ALWAYS AT THE LEFT, never centred;
     - NOTHING AT THE RIGHT, on any of them (the owner corrected this on 2026-11-26: a chevron on one row and not
       its neighbours says the rows are different KINDS of thing, and inside a drawer they are not - one opens the
       settings page, one toggles remote access, one goes to the account, and EVERY press there leaves the drawer). */
#panel { --rowglyph:calc(1.25 * var(--fs-ui)) }
/* **THE ROW'S LINE HEIGHT IS SET HERE AND NOWHERE ELSE** (measured 2026-11-29): every element of a drawer row - the
   <a>, the <button>, and the phone drawn in the button's cell - takes this one line, which is what makes the three
   rows ONE HEIGHT whatever element each of them is. A <button> defaults to normal where an <a> inherits, so the
   machine's press carried an inline line-height:inherit to answer that - and inherit took the FORM's, the body's
   1.5, where this rule says the label's 1.4: measured 39px against the other two rows' 37.6 (the settings rig's
   one box three times, and remote_row_shots.ts reading 14px/21px against 14px/19.6px). The inline style is gone:
   the row's one line is the one below. */
#panel .open { display:grid; grid-template-columns:var(--rowglyph) minmax(0,1fr);
  column-gap:var(--sp-2); align-items:center; box-sizing:border-box; width:100%; margin:0;
  padding:var(--sp-2); cursor:pointer; text-align:left; text-decoration:none;
  background:var(--bg); color:var(--fg); border:1px solid var(--line-hover); border-radius:6px;
  font-family:inherit; font-size:var(--type-label); line-height:var(--lh-label) }
/* A drawer row is NAVIGATION, not prose and not a form control, and it sat one layer above the session names it
   leads to (the owner, twice: the words in these two boxes read as headings beside the list). The label size is
   where navigation belongs; the TAP TARGET stays 44px through padding, so nothing about reaching it changed. */
/* **THE MACHINE'S ROW KEEPS THE DRAWER'S ONE COLUMN, AND THE PHONE FILLS THE CELL** (measured 2026-11-28 by the
   per-role gate, and it is what this row's own rule already said: "every row of THIS drawer reserves the same
   leading cell, and a row with no glyph leaves it EMPTY - which is what makes the words of all three rows start at
   ONE x"). THIS RULE USED TO SET grid-template-columns:minmax(0,1fr) FOR THIS ROW, and the comment beside it
   claimed the words then started "exactly where Settings does below it". They did not: the gate measured this
   row's words at x=21 and Settings at x=46.5, because Settings still reserved the cell this row had given up -
   and one drawer has one column of words. (The PHONE's own drawer is the exception, and it is a different drawer:
   #panel:has(.acctgo) reserves no cell at all, because nothing there leads with a glyph.) */
#panel .open.acctbtn svg { margin-right:var(--sp-1); vertical-align:-0.125em }
#panel .open:hover { border-color:var(--fg) }
/* THE WORD IS ITS OWN CELL, so a long address ellipsises rather than running under the row's edge, and so the
   sentence under an unsigned row has a column to line up with (.acctwhy below). */
#panel .open .rowtext { min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap }
/* NOTHING AT THE RIGHT OF A DRAWER ROW (the owner, 2026-11-26): the chevron came off. Inside the drawer every row's
   press leaves it, so the mark distinguished nothing and made one row look like a different kind of thing. */
/* THE THIRD STATE OF THE DOOR (Xiaohu, 2026-10-11). On the new-session page the same row is drawn DISABLED
   instead of being removed: it keeps the sidebar answering "where am I", and it keeps the shape, the width
   and the margin of the live door, so nothing around it moves between the two pages. It takes no focus
   (tabindex="-1" on the markup) and no pointer, because pressing it could only discard what was typed. */
#panel .open.current { color:var(--dim); border-color:var(--line); background:var(--panel);
  cursor:default; pointer-events:none;
  /* THE SAME COMPOSITE, WITHOUT A STACKING CONTEXT - see the note below. The plain values above are what a
     browser without color-mix falls back to; these three are what opacity .55 over --panel actually computed. */
  color:color-mix(in srgb, var(--dim) 55%, var(--panel));
  border-color:color-mix(in srgb, var(--line-hover) 55%, var(--panel));
  background:color-mix(in srgb, var(--bg) 55%, var(--panel)) }
/* **THE GREY IS THREE COLOURS AND NOT AN OPACITY, AND THAT IS A LAYERING FACT** (the owner's phone,
   2026-11-24: the last row's dots menu was drawn UNDER this button - the pill sliced across the menu's first two
   items - and ONLY when the door was grey, which is the clue that found it).
   
   WHY opacity .55 DID IT: an element with opacity below 1 becomes a STACKING CONTEXT, and one whose z-index is
   auto is painted with the POSITIONED boxes rather than with the in-flow ones. So this static button, which sits
   AFTER the session list in #wsbody, started painting over the absolute .sheet that hangs out of a row. In every
   other state the door has opacity 1, takes no group, and the menu painted above it - which is exactly the
   "only when it is grey" the owner reported. Measured at 390x844: the pill's own text was legible ON TOP of
   "stop agent" and "model", and those two rows were readable THROUGH it, because 55% of the pill is 45% of
   whatever is behind.
   
   THE FIRST FIX FAILED AND IS WORTH THE SENTENCE: a veil (a ::after carrying --panel at 45%) reproduced the
   colours exactly but needed "position:relative" on the button to hang on - which puts the button in the very
   layer that caused the bug, one step further along. Measured: the pill still covered the menu.
   
   SO THE GREY IS COMPUTED INSTEAD: 0.55 x the door's colour + 0.45 x --panel, which is what the compositor was
   doing anyway, written as three color-mix lines that take no group and no position. --panel is the backdrop
   (this button sits on it), so the picture is the picture, and the one difference is intended: over another box
   the door now hides what is behind rather than showing it through, which is what a disabled button should do.
   color-mix is already used in SHELL_CSS, and the plain lines above it are the fallback for a browser without
   it: dimmer, never invisible. */
/* THE RENAME CARD'S OWN RULES ARE GONE WITH ITS MARKUP (2026-11-28): it is the page's one card now, and its
   block is THE ONE CARD's, further down this sheet. The measurement that put the field out of the row -- a box
   nested in a span that carries text-overflow:ellipsis and white-space:nowrap, inherited, painted as a bare
   "..." -- is in client/panel.js at renameBody, where the field is built. */.renameacts button:hover { color:var(--fg); border-color:var(--line-hover) }
/* THE SESSION MODEL PICKER'S SCRIM AND CARD ARE GONE WITH ITS MARKUP (2026-11-28): the card is the page's one
   card (THE ONE CARD, below), and what a picker brings is its body -- .modelpick and the row rules under it. */.modelscrim.shut { display:none }
/* **THE SETTINGS PAGE IS THE SCREEN** (the owner, 2026-11-25; it was a page INSIDE the drawer for a day, which
   he used and rejected: "Setting怎么全到侧边栏了?这太挤了,不是我的意思"). #settingspage is a top-level element in the
   document - shared/web_page_html.ts inserts it OUTSIDE #panel, last in the body - and this rule is what makes it
   a view rather than a block in the flow: FIXED to the viewport, its own scroll box, an opaque fill of its own (so
   the conversation behind it is not read through), and NO z-index: it is the last positioned element in the body,
   which is what puts it over the drawer, the app panel and the top row (the same document-order rule #appmenu
   states, and tests/web_test.ts holds the page's zero).
   **[hidden] HAS TO BE NAMED**, and that is the trap this stylesheet has paid for three times (#provform,
   .provservicemenu, .renamescrim): an author display rule outranks the user agent's own [hidden] { display:none }
   whatever the specificity, so a page carrying display:flex and hidden at once would be on screen. */
#settingspage[hidden] { display:none }
/* **THE VIEW THAT FILLS THE SCREEN UNDER THE APP BAR** (the owner, 2026-11-25). It starts at --tabsh, because the
   bar above it is the APP'S OWN (#top, shared/web_page_html.ts) and is not covered: the way out of this page lives
   in that bar's action slot, so painting a second bar over it was the thing he struck out. Everything else is the
   page's own inset: 12px at the sides and 24px under the last block, so it does not end on a rule. */
.settingspage { position:fixed; top:var(--tabsh, 0px); left:0; right:0; bottom:0; overflow-y:auto;
  overscroll-behavior:contain; box-sizing:border-box;
  display:flex; flex-direction:column; background:var(--bg); color:var(--fg);
  padding:var(--sp-3) var(--sp-3) var(--sp-5) }
/* THE ONE COLUMN INSIDE THE PAGE. It is the APP'S OWN LANE (--lane, THEME_CSS's 900px), which is the measure the
   conversation already uses - so on a phone the page is the whole 390px screen (the owner's point: it was the
   drawer's 300px column and "这太挤了"), and on a desktop it is a page rather than a row stretched across 1400px.
   **AND FROM 2026-11-28 THERE ARE TWO GAPS ON IT, AND THEY ARE A RATIO** (the owner, after the blocks read as
   "sitting against each other"): the ROW gap is --sp-3, the scale's own 12px, and it is still what a row spends on
   each side of its content and what a block spends between its label and its own body; the BLOCK gap is
   --gap-block, 2.5 x it - 30px - and it is the air between two blocks. One gap could not say both things: with four
   blocks plus the rows' own hairlines the page read as eight lines of equal weight, which is why the label's rule is
   gone (an upper-case letter-spaced label is already a marker) and the separation moved into the air.
   THE ROWS' ARITHMETIC IS UNCHANGED: a row is padding + one line + padding = 12 + 20 + 12 = 44, the thumb's target,
   and a list gives that first and last padding back (see .modelrow) - so a row's boundary reads 24px of air against
   a block's 30, and the two are visibly not the same kind of thing. */
.settingsinner { width:100%; max-width:var(--lane); margin:0 auto; box-sizing:border-box;
  display:flex; flex-direction:column; gap:var(--gap-block) }
/* **THE PAGE'S OWN TITLE, IN THE CONTENT** (the owner, 2026-11-25): the bar above carries the way out, so the name
   of the screen belongs here - the word settings, in the app's voice and at the body's size, ABOVE the blocks rather than
   as one of them. It is not a block label (those are 12px uppercase with a rule under them); it is the only thing
   on this page bigger than a row, and it is what makes the screen a page instead of a list of sections. */
.settingstitle { margin:0; font-size:var(--type-title); line-height:var(--lh-title); font-weight:600;
  color:var(--fg) }
/* ONE BLOCK: a SMALL label, a rule, then the content - the same weight as SESSIONS (#panel h2 above), which is
   what makes two blocks read as two parts of one page rather than as two pages. Nothing inside a block is a big
   heading: the row is the heading a list needs, and a block that announced itself twice was the mess this page
   replaced. gap is the column primitive's own rhythm; the rule is a hairline and takes no room. */
.block { display:flex; flex-direction:column; gap:var(--sp-3) }
/* **THE PAGE HAS TWO HEADING LEVELS AND NO THIRD** (the owner, 2026-11-26). The page's title, then the block
   labels - and that is all. add a value was a THIRD: the block label's own 12px UPPERCASE drawn over a form, so
   the sensitive block announced itself twice and the form read as a section of the page rather than as the block's
   own last thing. It is a FIELD LABEL now (.provlab), the same small label as name and value under it - which is
   exactly what it is a label FOR. **AND SINCE 2026-11-28 THE LABEL HAS NO RULE UNDER IT**: an upper-case,
   letter-spaced label is already a marker, so a hairline under it was a SECOND marker for the same thing, and with
   the rows' own hairlines the page read as eight lines of equal weight. The separation is the air between blocks
   (--gap-block, .settingsinner above) and the BREAK is the label itself. */
.blocklab { margin:0; font-size:var(--type-label); line-height:var(--lh-label); letter-spacing:.08em;
  text-transform:uppercase; color:var(--head); font-weight:600 }
/* **NO CONTROL IS LEFT TO THE USER AGENT'S FONT** (the owner, 2026-11-26): every input, select and textarea on
   this page takes the body's size and the page's own family, whether or not it wears .field. The one that was missed -
   a checkbox inside the traces switch - was the fifth font size on the page and the second family, which is exactly
   what a mechanical gate is for. */
#settingspage input, #settingspage select, #settingspage textarea { font-family:inherit;
  font-size:var(--type-body); line-height:var(--lh-body) }
/* and the drawer's own heading takes the same token as a block label, so the two sheets agree about what a label is */
#panelroot h2 { font-size:var(--type-label); line-height:var(--lh-label) }

/* THE SENSITIVE BLOCK'S ONE SENTENCE, in the notes' own voice and at its own size: it says what the list is for
   without explaining how any of it works. */
/* **THE BLOCK'S ONE PARAGRAPH, AT THE BODY'S SIZE** (the owner, 2026-11-26): it is the only paragraph on this page,
   and it is prose a person reads rather than a note beside a control - so it is --fs-body and the same --dim as every
   other piece of explanatory text. No heading over it, no bullets, no bold inside it: what it says is the rule. */
.blocksaid { margin:0; font-size:var(--type-label); line-height:var(--lh-label); color:var(--dim) }
/* **A ONE-LINE FACT ABOUT THE ROWS UNDER IT** (the owner, 2026-11-27): the model block had no sentence saying that
   pressing a name does anything, so it says that and nothing else.
   MUTED, AND AT THE BODY'S SIZE (corrected 2026-11-28): it was drawn at the meta line's 12 while the sensitive
   block's note beside it was 16, and the two are the same role - THE NOTE UNDER A BLOCK LABEL, which this page has
   ONE size for, the body's. It is prose a person reads, exactly as .blocksaid is; a note that is always there is
   still prose. (.provnote keeps the meta size: it is a line the SERVER says about a state, and it is toggled.) */
.blockhint { margin:0; font-size:var(--type-label); line-height:var(--lh-label); color:var(--dim) }
/* **A LINK INSIDE A SENTENCE IS THAT SENTENCE'S INK** (2026-11-28, found in this rig's own picture of the
   traces block): "account -> traces" sits inside the block's prose and the USER AGENT drew it - blue, the
   browser's default - on a page whose every other mark is the theme's. It is still visibly a link
   (underlined) and it is still the line it belongs to: the same treatment the drawer's account link has
   (web_shell_css.ts, .acctlink). The per-role gate's census claims this now, so a second ink inside one line
   fails rather than being seen by eye. */
.blocksaid > a, .blockhint > a, .blocksaid a, .blockhint a { color:inherit; text-decoration:underline }


.modelwho { color:var(--dim2) }
.modelnote { margin:0; color:var(--dim2); font-size:var(--fs-meta) }
/* THE ONE LINE THAT EXPLAINS A DIFFERENCE (modelRunLine, client/panel.js): 'Running X - switches to Y at its
   next turn.', drawn only when there IS a difference, and taking no room when there is not.
   **IT IS THE DIALOG'S STATEMENT, NOT A FOOTNOTE** (card t20261109-101443-b052, measured in real Chrome
   2026-11-09 - test/browser-test/model_dialog_rig.ts): it was --fs-meta/--dim2, the same 12px grey as the
   boilerplate sentence above the list, and a person looking at the picture found the two marks first and this
   line LAST, at the bottom of the card in its quietest type. The line is the answer the two marks leave open
   ("so which one is it on NOW?"), and it exists only when there is something to say, so it is drawn at the
   BODY's size and colour - the same 14px as a candidate's own name, and above the note rather than beside it
   in a row of grey. No word moved: what the fixing cost is measured in the rig, not in the dialog's prose. */
.modelrun { margin:0; color:var(--fg); font-size:var(--fs-ui) }
.modelrun:empty { display:none }
/* **THE LIST IS NOT ITS OWN SCROLLER** (the owner, 2026-11-27, from his own screenshot: four models, and the fourth
   row's action line was not there - only its title, then the rule, then add a model). It was CLIPPED, not omitted:
   the list carried max-height:40vh with overflow:auto, and at 844px that is 337px, which three rows fit inside and
   four do not. The page is already a full-screen scroller (#settingspage), so an inner one bought nothing and hid a
   row's actions behind its own edge. */
.modellist { display:flex; flex-direction:column; gap:var(--sp-1) }
/* **ONE CANDIDATE IS ONE ROW OF THIS PAGE, AND NOT A CARD** (the owner, 2026-11-28: the choice cards inside the
   dialog "are rows"). It was a box - a 6px radius, a border on all four sides and 8px of padding - so the one list
   the product draws inside the card was drawn in a shape no list on the page has. It wears the model block's own
   drawing now: a hairline above, no box, no radius, no padding of its own, the page's one gap as the row's
   vertical padding, and the mark in a RESERVED 1em CELL at the left, which is the settings page's model row.
   THE GRID IS ONE CELL, ONE NAME, AND THE THREE FACTS UNDER THE NAME: the cell and the name on the first line,
   the meta on the second, so every name starts at ONE x whether its row is marked or not. */
.modelopt { display:grid; grid-template-columns:1em minmax(0,1fr); column-gap:var(--sp-1);
  row-gap:var(--sp-1); width:100%; box-sizing:border-box; margin:0; padding:var(--sp-3) 0;
  text-align:left; font-family:inherit; font-size:var(--type-label); line-height:var(--lh-label);
  cursor:pointer; background:none; color:var(--fg); border:0; border-top:1px solid var(--line);
  border-radius:0 }
.modelopt:hover { background:var(--panel) }
/* **THE PICK IS THE GLYPH IN THE RESERVED CELL** (the owner, 2026-11-28: "its CHOSEN badge (a check in the
   reserved cell)"). It was the WORD chosen, upper-cased and letter-spaced - a badge, in a row that has no other
   words, saying a fact the row's own name can say by being the one that is marked. The glyph and the cell are
   .modelpick's, exactly as the settings page's model row has them, and the name's weight is the second mark. */
.modelopt.chosen .modeloptname { font-weight:600 }
/* WHAT IS RUNNING NOW, when it is NOT the pick (card t20261109-101443-b052): a DASHED hairline where a row's rule
   is solid, because the two marks are two different facts and what a person must tell at a glance is which row is
   the choice and which is the fact. Never drawn together with .chosen on one row - modelMarks draws one mark when
   the two facts are one (client/panel.js). THE WORD THAT USED TO SAY IT IS GONE with the badge, and nothing is
   lost in words: the line under the list says "Running X - switches to Y at its next turn" in exactly the case
   where running and the pick are two different models, and that is the only case in which running is a second
   fact at all. */
.modelopt.running { border-top-style:dashed }
.modelopt .modelpick { grid-column:1; grid-row:1; display:block; width:1em; color:var(--fg) }
/* **AND BOTH COLUMNS WRAP A LONG TOKEN** (measured in this rig's own picture, 2026-11-28): a model id IS a path,
   and with no overflow-wrap the path ran past the card's edge and gave the card's body a HORIZONTAL scrollbar - a
   dark bar across the top of the action row. The settings page's own row (modeltext) already pays this, for the
   same reason: a row you can read beats two rows you cannot. */
.modeloptname { grid-column:2; grid-row:1; overflow-wrap:anywhere }
.modeloptmeta { grid-column:2; grid-row:2; color:var(--dim); font-size:var(--type-meta);
  line-height:var(--lh-meta); overflow-wrap:anywhere }
.modelwait { color:var(--dim); font-size:var(--type-meta) }
/* THE REFUSAL, in the dialog and in the panel's own error colour (.err is SHELL_CSS's). An empty line takes
   no room and draws nothing, so a dialog that has nothing to say is a dialog with no gap in it. */
.modelmsg { margin:0; font-size:var(--fs-meta) }
.modelmsg:empty { display:none }
.modelacts button:hover { color:var(--fg); border-color:var(--line-hover) }
/* NO MEDIA QUERY IN THIS STRING, deliberately. The width-specific half of the panel -- a column on a
   desktop, a drawer on a phone -- is in SHELL_CSS (loombot/web.ts), beside #top, #scrim and the column
   offsets it depends on: the panel is a fixed box rooted at --tabsh, and a breakpoint in this file could
   only describe it as something else.
   ONE WAY INTO THE LIST, and no second one: #menu is it, a drawer on a phone and a column on a desktop, so
   every page reaches the same list the same way and no two pages can come to disagree about what a workspace
   is. tests/loombot_panel_test.ts pins the absence of anything else -- a banner,
   or an attribute on the panel saying whether it is open -- in both this stylesheet and the markup. */

/* THE MODEL'S DOOR, in the panel because a first-run user has no session to press: its label is the state
   ('model: <name>', or 'add model'), so the one fact a person needs is readable without opening anything.
   IT WEARS .open, the same class the new-session link does: one button shape, one width, one gap, which is
   what makes the sidebar's two controls line up. The only thing it adds is the ellipsis - a model spec is
   longer than this column, and a door that wraps to two lines moves everything under it. */
/* THE SETTINGS ROW CARRIES NO SHAPE OF ITS OWN ANY MORE (2026-11-26): it was display:flex with
   justify-content:space-between, which is a SECOND drawing of a row that .open already draws, and it centred
   nothing and aligned nothing that the grid does not. The ellipsis this rule used to put on the BOX lives on the
   word's own cell now (#panel .open .rowtext), so a long word cannot move the chevron. */
/* **THE TWO ROWS ARE ONE ROW TWICE** (the owner, 2026-11-25). They share a box, a width and a border (both wear
   .open), and they were still two typographic rules: the account press was CENTRED because .open is
   - it is the new-session link's shape - while Settings was left with its chevron at the right. A person reads
   the two together, so they read as a pair: the label at the left, an icon leading it, and the chevron only on the
   row that NAVIGATES (#provbtn) - the remote access row is a press, not a way to another page. */
/* BOTH ROWS SAY IT, INCLUDING THE FLEX ONE: #provbtn positions its word with justify-content, so its computed
   text-align changes nothing on screen - and having the two rows compute the SAME value is what stops the next
   .open rule from centring one of them again. */
#panel #acctbtn, #panel #provbtn, #panel #newsession { text-align:left }
/* THE ONE SENTENCE AN UNSIGNED MACHINE IS OWED (shared/account_line.ts unsignedWhy, the owner 2026-11-26): a
   row's meta type, and its LEFT EDGE IS THE ROW'S TEXT rather than the box's edge - sp-2 of padding, the reserved
   cell, and the grid's gap - so it reads as belonging to the row above it instead of as a fourth inset.
   ONLY the real thing's words are here: the element itself is in the markup, and only while unsigned. */
#panel .acctwhy { margin:var(--sp-1) 0 0; padding-left:calc(var(--sp-2) + var(--rowglyph) + var(--sp-2));
  font-size:var(--type-meta); line-height:var(--lh-meta); color:var(--dim) }
/* **THE PHONE'S ACCOUNT ROW CARRIES NO MARK, AND ITS DRAWER RESERVES NO CELL** (shared/account_line.ts phoneRow; the
   owner, 2026-11-27, from two screenshots). The dot went first - green when the link was up, grey when it was not, and
   the grey was a lie mid-conversation: on a phone the page arriving IS the proof that the machine can be reached. So
   there is no rule for a dot here, because there is no dot.

   AND THEN THE CELL THE DOT SAT IN WENT, which is the line below. A reserved leading cell earns its 25px when a row
   LEADS with a glyph - the machine's phone, drawn in '#acctbtn' - because then every row must start its word past it
   or the drawer has two left edges. On the document a PHONE is served, no row leads with anything: the dot went, and
   the empty span that replaced it was an INDENT WITH NOTHING IN IT, so the address began further right than the
   'Settings' under it for no reason a reader could see. '.acctgo' is that row and no other row in the tree has it, so
   it is the whole of the test: the drawer that has one reserves no cell, and its three words start at the row's own
   padding - ONE x, measured 390x844. Everything else here is untouched, the machine's page included: ':has(.acctgo)'
   cannot match a document whose account row is '#acctbtn'. */
#panel:has(.acctgo) .open { grid-template-columns:minmax(0,1fr) }
/* THE SETTINGS PAGE'S OWN COLUMN, and it is a plain <main>: SHELL_CSS gives main the room the panel occupies
   on a desktop and makes it full width under 720px, which is the whole reason this content is not inside
   #panel. It is a column on the SPACING SCALE (SHELL_CSS's --sp-4) rather than on 8px invented here - the
   section's own blocks, and the field rows inside the form, are one rhythm - and the measure is capped because
   every field here is a line of text and a long line of text is hard to read.
   **AND THE DAEMON'S SECTION IS IN THE SELECTOR RATHER THAN BESIDE IT** (Xiaohu, 2026-10-05): its note and
   its button were direct children of <main>, which none of this reaches, and the note - white-space:pre-wrap,
   so its long line is kept whole - ran to the viewport's edge instead of wrapping in the column. */
/* NO MEASURE OF ITS OWN ANY MORE: the block was capped at 34rem while the page was a 390-px drawer column, where
   the cap never bound and the whole page was cramped. The measure is .settingsinner's now (the app's lane), one
   number for the page rather than one per block. */
#settingsmodel, #settingsdaemon { display:flex; flex-direction:column; gap:var(--sp-3) }
/* **THE CLOSED STATE HAS TO BE ABLE TO WIN**, and this line is the whole of it (Xiaohu, 2026-10-05: the model
   form was on screen on arrival, while the script's own tests agreed it was closed). An AUTHOR rule outranks
   the user agent's own [hidden] { display:none } whatever the specificity, so setting el.hidden left #provform
   - class .fieldcol, display:flex - and #provlistwrap exactly where they were. IDS, so the line cannot lose to
   the class it is fixing.

   **JUDGED PER ELEMENT, AND NOT ONE MORE.** A blanket [hidden] { display:none !important } rule would answer
   for every [hidden] on every page, including the ones doing something this file knows nothing about, and it
   would HIDE the next trap instead of making somebody look at it. So each element is here because its own
   class sets a display, and the rule names that id: #provkeys' class is .fieldrow (SHELL_CSS), hidden by
   provShow for a bedrock entry - measured in Chrome 2026-10-09 as the ONE dead switch left of the
   twenty-two element/page candidates: hidden -> display flex at 1400px AND at 390px, so the key fields sat
   on screen beside the aws line that replaced them. #provsave and #provcancel are named though .btn sets no
   display of its own: they are switched by that same call, and a display rule on .btn one day would break
   these two and no other button.

   WHAT NEEDS NO LINE: .provnote never sets a display at all, so every note toggled by the attribute - the
   daemon's, the form's, the devices', the panel's - is hidden by the user agent's rule alone. That is
   asserted rather than assumed (tests/web_test.ts holds the family to it), so a .provnote that grew a
   display rule would fail there instead of going quiet on the page. (Same trap .renamescrim's comment names
   for the rename dialog, which took a .shut class for it.)

   **AND THE CHATGPT BLOCK IS THE SAME TRAP IN THREE NEW ELEMENTS** (2026-11-06). #provurlrow and #provcodex
   are .fieldrow - display:flex, so the attribute alone would leave the endpoint row on screen beside the
   sign-in block that replaced it, which is precisely the dead switch #provkeys was - and #provcodexgo is a
   .btn, named for the reason #provsave is: no display on .btn today, and a rule arriving on it one day must
   not silence these three in particular. */
/* AND THE VALUE FORM IS THE SAME TRAP (2026-11-26): it is shut by the attribute until its action is pressed, and
   .fieldcol sets a display, so an author rule would outrank the user agent's own [hidden] one. */
/* **AND THE SHEET'S OWN FIVE** (2026-11-27): #sheet is display:flex, and the four action buttons wear a class
   whose rule sets nothing today - named here for the reason #provsave is, because a mode's controls are hidden by
   this attribute and a display rule arriving on .btn or .blockact one day must not leave them on the screen. */
/* AND THE CARD'S OWN TWO CONTROLS ARE NEVER AMONG THEM: they are built by client/panel.js with no display rule of
   their own beyond the row they sit in, and the card itself is named where THE ONE CARD's block is. */
#piiadd[hidden], #provform[hidden], #provkeys[hidden],
#provurlrow[hidden], #provcodex[hidden], #provcodexgo[hidden] { display:none }
/* **THE OLD SHEET'S SECTION SPACING IS GONE, AND THAT IS THE POINT** (the owner, 2026-11-25). Two rules lived here:
   #settings section + section (24px of margin and of padding, plus a rule) and #settingsdaemon's own 24px step,
   which is where "the gap before the next block's label is bigger again" came from. There is no #settings document
   any more - the blocks are one page of their own now - and their space is --sp-3 between them and nothing else,
   so the two rules are DELETED rather than tuned: two numbers for one space is how they came to disagree.
*/

/* THE PAGE'S ONE GAP REACHES INSIDE ITS COLUMNS: the model form, the sensitive form, the device list and the traces
   switch are columns on the shared primitive (--sp-4, SHELL_CSS), which is the right step for a SHEET and one step
   too big beside blocks spaced 12px apart. The primitive itself is untouched - apps and dialogs use it - so this is
   the settings page's statement about its own columns. */
#settingspage .fieldcol { gap:var(--sp-3) }
/* **THE TRACES SWITCH IS A ROW, AND THE PAGE DRAWS ITS MARK** (2026-11-28). It was a plain
   a plain label and a checkbox, so the BROWSER drew the box: one blue square of user-agent ink
   on a page whose every other mark is the theme's own - and the setting's state is exactly what that mark
   is for. The page's mark is a GLYPH IN A RESERVED 1em CELL (.modelpick, .modelopt), so the switch wears it
   and the checkbox paints nothing at all: laid over the cell, invisible, and still the whole of the control
   - its checked attribute IS the served state, it is what the label presses, what a screen reader
   announces, and what takes the focus. SO NOTHING IS GIVEN UP TO BE DRAWN: what changed is who paints it.
   THE CELL IS RESERVED IN BOTH STATES, like every other row's: the words start at ONE x whether uploading
   is on or off, and the empty cell when it is off is the same fact a marked model row leaves behind.
   NO HAIRLINE: this row is the first thing under the block's label and not an entry in a list, so its air is the
   row's own padding - the same 44px a list row spends, without drawing a line under the label. THE TOP END OF THAT
   PADDING IS GIVEN BACK, by the rule under this one: padding spent INSIDE a block, on top of the gap that already
   separates it from the label, is a second gap.
   AND THE DISCLOSURE IT REPLACES IS GONE (.settingsabout, 2026-10-31 - 2026-11-28): a ▶ that opened three
   paragraphs was a FOURTH interaction shape on a page of labels, prose and rows, and it hid the one sentence
   a person needs before the press. See shared/settings_view.ts for what replaced it, and why fewer words
   beat a second shape. */
.consentrow { display:grid; grid-template-columns:1em minmax(0,1fr); column-gap:var(--sp-1);
  align-items:baseline; width:100%; box-sizing:border-box; margin:0; padding:var(--sp-3) 0;
  font-size:var(--type-label); line-height:var(--lh-label); cursor:pointer }
/* **THE FIRST ROW OF A BLOCK GIVES ITS TOP PADDING BACK** (measured 2026-11-29): .consentrow is the first thing
   under its block's label and spends --sp-3 above its words as the row's own air, so the step from the label to the
   words was the block's gap PLUS that padding - 24px, where the model, sensitive info and devices blocks all step
   12. A MARGIN and not a smaller padding, exactly as the model's and the sensitive block's action rows give back
   their own (#settingsmodel .actionrow below): the 44px target keeps its shape, and the block's gap is the one
   number again. settings_page_shots.ts claim 5 measures all four blocks. */
#settingsconsent .consentrow { margin-top:calc(-1 * var(--sp-3)) }
.consentbox { grid-column:1; grid-row:1; align-self:center; width:1em; height:1em; margin:0; padding:0;
  appearance:none; -webkit-appearance:none; background:none; border:0; border-radius:0; opacity:0 }
.consentpick { grid-column:1; grid-row:1; display:block; width:1em; color:var(--fg) }
.consentrow > .blocksaid { grid-column:2; grid-row:1 }
.consentbox:focus-visible + .consentpick { outline:2px solid var(--fg); outline-offset:2px }
/* THE LABEL IS THE CONFIG KEY, so it is written the way the file writes it - lowercase, exactly - in the
   label voice: small and dim, because the field under it is what a person is reading. */
.provlab { margin:0; font-size:var(--type-label); line-height:var(--lh-label); color:var(--dim) }
.provfield { width:100%; box-sizing:border-box; font-family:inherit; font-size:var(--type-body);
  line-height:var(--lh-body); color:var(--fg);
  background:var(--bg); border:1px solid var(--line-hover); border-radius:4px; padding:var(--sp-1) var(--sp-2);
  text-overflow:clip; white-space:pre }
/* **THE SUGGESTION MENU IS OURS, AND THE REASON IS GEOMETRY** (Xiaohu, 2026-10-05). The native datalist
   popup is drawn by the OS: no CSS reaches it in any browser, so its width and its place on screen were never
   ours to correct - and his screenshot showed it covering the keyEnv field beside the box it suggests for.
   THE MENU IS ANCHORED TO THE BOX IT SUGGESTS FOR: .provurlbox IS that box (the input's own parent), so the
   menu takes its left edge, its whole width (box-sizing, so the two borders do not add to it) and the space
   directly under it. It can cover nothing BESIDE the field, only the rows below it - which is what a menu does.
   IT IS POSITIONED, so it paints over the fields that follow it in document order with no z-index anywhere:
   the order this sheet has kept everywhere else (see the settings page's own scrim/panel note). */
.provurlbox { position:relative }
.provservicemenu { position:absolute; left:0; top:100%; box-sizing:border-box; min-width:100%; max-width:100%;
  display:flex; flex-direction:column; background:var(--bg); border:1px solid var(--line-hover); border-radius:4px }
/* THE CLOSED STATE, AND IT NEEDS A LINE OF ITS OWN for the reason #provform does: this rule is display:flex,
   which outranks the user agent's [hidden]. */
.provservicemenu[hidden] { display:none }
/* ONE SUGGESTION: the service's label and the KEY VARIABLE that comes with it, in the page's own text size
   because it is a line a person reads, not a hint. Ellipsised rather than wrapped, so a row is one line and
   the menu's height stays predictable. */
.provserviceopt { font:inherit; font-size:var(--fs-ui); color:var(--fg); cursor:pointer; white-space:nowrap;
  overflow:hidden; text-overflow:ellipsis; padding:var(--sp-1) var(--sp-2) }
.provserviceopt[aria-selected="true"] { background:var(--you-bg) }
/* THE PROTOCOLS ARE A LIST OF BUTTONS, not a select: a phone fights a native select with its keyboard, and
   the chosen one is marked by a class because a press rebuilds the whole list. */
.provprotocols { display:flex; flex-wrap:wrap; gap:var(--sp-2) }
.provprotocol { font:inherit; font-size:var(--fs-meta); padding:var(--sp-1) var(--sp-2); border-radius:6px;
  cursor:pointer; background:var(--bg); color:var(--dim2); border:1px solid var(--line) }
.provprotocol:hover { color:var(--fg); border-color:var(--line-hover) }
.provprotocol.on { color:var(--fg); border-color:var(--line-hover); background:var(--you-bg) }
/* THIS SHEET'S OWN WORDS: a refusal, a warning and the override notice are the same weight, and the bad ones
   take the theme's danger colour rather than a shade invented here. */
.provnote { margin:0; font-size:var(--type-meta); line-height:var(--lh-meta); color:var(--dim);
  white-space:pre-wrap }
.provnote.bad { color:var(--danger-fg) }
/* **A WORKDIR IS ONE UNBREAKABLE TOKEN, AND THE PAGE PAID FOR IT SIDEWAYS** (the owner, 2026-11-26). The path this
   line prints has no spaces in it, so it could not wrap: the page scrolled sideways by its length - pageOverflow:
   34 in this rig's own report, at 390px. overflow-wrap:anywhere breaks it, and it also takes the token out of
   the element's MIN-CONTENT width, which is the half that decides whether the page may be wider than the screen at
   all. word-break would break it too and would break ordinary words as well, so this is the rule that is used. */
#consentdir { overflow-wrap:anywhere }
/* THE FORM'S OWN VERBS - save writes this entry, verify asks whether what runs answers - ARE THE SHARED
   PRIMITIVES AND NOTHING LOCAL (SHELL_CSS, 2026-10-05): .actrow puts the space ABOVE the strip, which is the
   line maxTokens used to sit against, and .btn is the one button shape. There were three rules here that
   said the same thing as those two, which is how the strip came to have no space above it at all.

   **THE PAGE WEARS ONE BOX, AND IT IS THE FORM'S SUBMIT** (the owner, 2026-11-26). THREE SHAPES, ONE DRAWING
   EACH: a ROW ACTION is plain text at the row's right (.modelact), a BLOCK ACTION is a row at the end of the list
   (.blockact), and a FORM SUBMIT is the one boxed control on the page. A box is how this page says "this submits
   the form you are looking at", so a second one makes that sentence untrue - and the page had six: save, cancel,
   verify, the Codex sign-in, revoke, revoke all.
   THEY ARE STILL .btn: the primitive keeps the height, the cursor, focus and disabled, and this page takes only the
   BOX off. THE SUBMIT IS SCOPED THROUGH ITS FORM, so nothing here can make one of the others a button again. */
#settingspage .btn { padding:0 var(--sp-1); background:none; border:0; border-radius:0; color:var(--dim2) }
#settingspage .btn:hover { color:var(--fg) }
/* **AND THE ONE BOX IS THE SHEET'S ACTION** (2026-11-27): a box is how this page says "this press is the one that
does what the card says". It used to be scoped through the form, which stopped being true the moment the form's
two controls moved into the card's own action row - so it is a class on the three action buttons now, and the
card's rule (below, THE SHEET) is where the drawing lives. */
/* A ROW'S DESTRUCTIVE VERB IS ONE RULE FOR THE WHOLE PAGE NOW (.modelact.modeldel, .piirowdel and .devrowdel,
   below): a hollow BOX is not something this page draws any more, and .provrowdel had been styling markup no
   element carried since the model card was struck out on 2026-11-24. Deleted rather than kept in case - in case of
   WHAT is the question a rule with no consumer cannot answer. */
/* THE DAEMON'S OWN CONTROL (dev-only), and the other destructive thing on this page: a HOLLOW button - no
   fill at all, so it can never read as the page's primary action, which Save is - with the theme's danger
   colour on its LABEL and its BORDER. It sits in .provdaemon rather than in .acts, so it carries its own
   rule: the .acts rules are scoped to that strip and never reached this button. */
/* AND THE DAEMON'S OWN CONTROL IS TEXT TOO, because the page's box count is one (#settingspage .btn above): a
   destructive block action, at the list's LEFT edge, in the theme's danger ink and nothing else.
   **AND IT WEARS THE PAGE'S OWN DESTRUCTIVE CLASS** (2026-11-28): it was .act.danger - the DRAWER's button
   primitive wearing a colour - so the per-role gate could not tell this press from a menu item and measured it
   nowhere at all, and a class is what a role is FOUND by. .blockdel is a block action that deletes, the same
   family as .modeldel / .piirowdel / .devrowdel, so it is judged WITH them: one size, the one danger ink, and
   the page's one card asking first (client/panel.js closeDaemonAsk). */
/* **verify IS THE FORM'S LAST LINE: A TEXT ACTION AT THE END OF THE FIELDS** (the owner, 2026-11-28, moving it).
   It sat ABOVE the fields until he reported it missing on the deployed page - and the diagnosis was the PLACEMENT,
   not the element: it was in the DOM, flexed, inside the card and in every measurement (y=98, 51x44, above the name
   field). What it looked like was the form's header: the first words under a card titled "edit alpha" are read as a
   subtitle, and nothing has been typed yet for them to check.
   SO IT MOVED, IT DID NOT CHANGE ITS KIND: it is still not a submit and it is still NOT in the submit row - that row
   is cancel / save and nothing else, two controls, and a third there is the "three of everything" this pass removed.
   Plain text, left aligned, one size, at the flow's own order: fill, test if you want, save.
   NO HAIRLINE OF ITS OWN and no margin of its own: the card's one line is the action row's border-top below it, and
   the column's gap (--sp-3) separates it from the last field.
   THE RULE FOR ANY FUTURE NON-COMMIT ACTION ON A FORM: the END of the fields, never above them, never in the commit
   row. Its row carries 44px; the press is only the word. */
.verifyme { display:flex; justify-content:flex-start; align-items:center; min-height:44px;
  margin:0; padding:0 }
.provdaemon { display:flex; justify-content:flex-start; margin-top:var(--sp-1) }
.blockdel { font-family:inherit; font-size:var(--type-meta); line-height:var(--lh-meta);
  padding:0; cursor:pointer;
  background:none; border:0; color:var(--danger-fg) }
.blockdel:hover { text-decoration:underline }
/* THE FIELD THAT MATTERS (the openai protocol aimed at a server of your own, where the protocol owns no
   endpoint): a brighter border, and nothing else - the placeholder inside it says what it wants. */
.provfield.point { border-color:var(--fg) }
/* A FIELD A SAVE WILL NOT READ IS DISABLED, and it has to LOOK disabled. .btn:disabled says the same thing
   for a button; this one is for a text box, and it stays because a disabled control is the page's grammar
   rather than one state (the box it was written for, #provenv, is enabled now that there is only one key
   source - Xiaohu, 2026-10-05). */
.provfield:disabled { opacity:.5; cursor:not-allowed }

/* **THE CONFIGURED MODELS, AS ROWS THAT SAY ONE FACT** (the owner, 2026-11-24). A row is the model's name, a mark
   when it is the one new sessions run on, and its own small edit and delete; add a model is a row of the same
   shape at the end. What the row used to be was a card - a name line, a meta line carrying the protocol, the model,
   the endpoint and the window, and a strip of three buttons under it - which repeated the block's own subject four
   times and made a nine-entry list a screen and a half.
   THE MARK IS A GLYPH AND A CLASS, not just a colour: ✓ is in the text, so a screen reader hears which entry
   runs, and the class brightens the row for a person looking at it. The name is the press that makes this entry the
   one new sessions run on (the 'use this' verb), which is why it is a button; the two verbs beside it are small and
   quiet because they act on one entry rather than on the section. */
.modellist { display:flex; flex-direction:column }
/* **ONE ROW, WHICHEVER LIST IT IS IN** (the owner, 2026-11-26: "像你这样有文字,有按钮还有不同大小不行。必须统一").
   A model, a sensitive value and a paired device are three KINDS of row and ONE drawing: a hairline above, the
   page's one gap as the row's own padding, the words at the LEFT with no inset of their own, and the row's actions
   in one column at the RIGHT. The device row used to be a CARD - its own border all round, its own radius, its own
   background, 8px of padding where a model row has 12 - so one page had two kinds of row and a person had to read
   each list as a different thing.
   AND THE TEXT HAS NO INSET, which is what lets a block action (add a model, revoke all) sit on the same left
   edge as the entries above it (see .blockact): a row that indented its own words would need a second rule for the
   row that adds rows.

   A ROW'S OWN PADDING IS THE PAGE'S ONE GAP, so a one-line row is 12 + 20 + 12 = 44 - the thumb target it was always
   meant to be - and a row that wraps grows by whole lines instead of being clipped. */
/* **A ROW IS CONTENT ABOVE, ITS ACTIONS BELOW** (the owner, 2026-11-26, item 21 - his own suggestion, and it is about
   TOUCH SAFETY rather than width): two words side by side on the right edge are a mis-tap waiting to happen, and the
   destructive one cannot be undone. So the actions get a line of their own, edit at the row's LEFT edge and
   delete at its right, and the width of the row is the distance between them. The rule between rows is the row's
   own border-top; there is no rule between the content and the actions, because they are one row.
   THE COST IS HEIGHT and it is measured rather than argued: 44 + 44 + the hairline per row. */
.modelrow, .piientry, .devrow { display:flex; flex-direction:column; align-items:stretch; gap:0;
  width:100%; box-sizing:border-box; margin:0; padding:0; background:none; border:0;
  border-top:1px solid var(--line); color:var(--fg); font-family:inherit;
  font-size:var(--type-label); line-height:var(--lh-label); text-align:left }
/* the content line: what the row IS, with the page's one gap above and below it */
.rowcontent { display:flex; align-items:center; gap:var(--sp-2); min-height:44px;
  padding:var(--sp-3) 0; box-sizing:border-box }
/* **THE GUTTER IS PAID BY EVERY ROW, NOT ONLY BY THE ONE WITH A MARK** (the owner, 2026-11-28). A model row
   reserves its 1em check cell and starts its name past it; a value's and a device's name started at the row's own
   edge - measured at 390x844: 30.0px for a model's name, 12.0px for a value's and a device's, which is one page
   with two left edges for the same kind of thing. The same sum the action line pays (the cell and the gap after
   it), so a model's word, a value's word and a device's word start at ONE x. */
.piientry .rowcontent, .devrow .rowcontent { padding-left:calc(1em + var(--sp-1)) }
/* **THE ACTION LINE**: 44px of it whatever is on it, and the two ends are the row's two edges. A row with ONE action
   puts it at the right, which is where the eye looks for a verb it might not want to press. */
.rowacts { display:flex; align-items:center; min-height:44px; box-sizing:border-box }
/* **ONE LEFT EDGE FOR THE WORDS IN A ROW** (the owner, 2026-11-27, and he has asked twice): the mark's slot
   (1em, empty on a row that is not in use) plus the gap after it is where a title starts, and the action line
   pays exactly the same amount so edit starts there too - the gutter is the only thing left of either.
   THE NUMBER IS ONE SUM AND NOT A VARIABLE, because tests/web_test.ts reads every gap and padding on this sheet
   and only calc( is a value it can judge: a --rowgutter would be a space nobody checks.
   A TWO-ACTION LINE puts edit at that edge and delete on the row's right; a row with ONE action puts it on the
   right, where the eye looks for a verb it might not want to press. */
.rowacts.two { justify-content:space-between }
.rowacts.two > :first-child { padding-left:0 }
.modelrow .rowacts, .piientry .rowacts { padding-left:calc(1em + var(--sp-1)) }
/* A ROW WITH ONE ACTION PUTS IT AT THE RIGHT; TWO-ACTION ROWS ARE .rowacts.two, whatever list they are in (the
   value row gained edit beside its delete, and justify-content:flex-end would have put both at the right edge
   with the row's whole left side empty). */
.devrow .rowacts { justify-content:flex-end }
.modelrow:first-child, .piientry:first-child, .devrow:first-child { border-top:0 }
/* **THE TWO ENDS OF A LIST GIVE THAT PADDING BACK**, which is what makes the space from the block's rule to the
   first row - and from the last row to the next block's label - the page's one gap rather than one gap plus a row's
   leading. A MARGIN and not a smaller padding: the 44px target keeps its shape all the way down the list. It is
   exact for a row of any height because the padding is the constant, and it is why the model's and the sensitive
   list's rows are laid out the same way. */
/* **AND A LISTED ROW CARRIES NO PADDING OF ITS OWN ANY MORE** (item 21, 2026-11-26): the gap above the content and
   below the actions belongs to .rowcontent and .rowacts, so the row's own padding is 0 and there is nothing to give
   back at either end of a list. The rule stays, empty of effect, as the place the next person will look. */
.modellist > .modelrow:first-child .rowcontent,
.piilist > .piientry:first-child .rowcontent,
.devlist > .devrow:first-child .rowcontent { padding-top:0 }
.modellist > .modelrow:last-child .rowacts,
.piilist > .piientry:last-child .rowacts,
.devlist > .devrow:last-child .rowacts { padding-bottom:0 }
/* AND THE ADD ROW IS THE MODEL BLOCK'S LAST ROW WHILE THE EDITOR IS SHUT, so it gives its padding back too; with the
   editor open it is followed by a form, which is why the cancel is asked for only then. */
/* THE ADD ROW IS THE MODEL BLOCK'S LAST ROW, and it gives its padding back so the space to the next block's
   label is the page's one gap. It is a BLOCK ACTION inside .actionrow (2026-11-26), so the rule names the row's
   container: the button is the press, the container is the row. THE :has(~ #provform[hidden]) HALF IS GONE WITH
   THE EDITOR (2026-11-27): the form is in the card now, so the add row is the block's last content always. */
#settingsmodel .actionrow { margin-bottom:calc(-1 * var(--sp-3)) }
/* AND THE SENSITIVE BLOCK'S ACTION IS ITS LAST CONTENT, so it gives its padding back too: without this the space
   under the block's action to the next label was 24px where the page says 12 (measured in the rig). */
#settingssensitive .actionrow { margin-bottom:calc(-1 * var(--sp-3)) }
/* **AN EMPTY CONTAINER IS NOT A PARAGRAPH**: #provnotices is in the flow whether or not the server sent a notice,
   and an empty flex item still costs the block a gap on each side - 24px of nothing between the rule and the first
   row, which was a third of what "rule to first row is a big gap" was made of. It holds only paragraphs of the
   server's words, so empty means nothing to say. */
#provnotices:empty { display:none }
/* NO HORIZONTAL PADDING, with the row itself carrying none: the name starts on the row's own left edge, which is
   the edge a block action under the list starts on. */
.modelname { display:flex; align-items:center; gap:var(--sp-2); flex:1; min-width:0; margin:0;
  padding:0; background:none; border:0; color:inherit; font:inherit; text-align:left; cursor:pointer }
.modelname:hover { color:var(--accent-fg, var(--fg)) }
/* **THE GUTTER IS RESERVED ON EVERY ROW** (the owner, 2026-11-27, from his own picture): the check mark was a span
   whose width only applied when it was a FLEX item, so a marked row's title sat one gutter right of an unmarked one's
   and the page had three left edges - the row's, the marked title's, the action's. Now .modelname is the flex container
   and the mark is a 1em block on every row, empty or not, which is the drawer's glyph slot for the same reason: a row
   that is not the one in use still pays the gutter, so the words line up down the page. */
.modelname { display:flex; align-items:baseline; gap:var(--sp-1); flex:1; min-width:0; text-align:left;
  background:none; border:0; color:var(--fg); font-family:inherit;
  font-size:var(--type-label); line-height:var(--lh-label); cursor:pointer }
.modelname .modelpick { flex:none; display:block; width:1em; color:var(--fg) }
/* **IT WRAPS, AND THAT IS HIS FINAL WORD** (the owner, 2026-11-26: "就像现在这样 配置名 · 上游模型路径 运行 wrap。我不觉得有
   任何问题。没必要做什么修改"). Three answers in one evening - wrap, then ellipsis, then wrap again - so the reason is
   written down rather than the shape: the profile name is what HE chose and says out loud, the model path is
   configuration detail, and a truncated line hides the half he is choosing between. A row you can read beats two
   rows you cannot. The title stays because it costs nothing. */
.modelname .modeltext { flex:1; min-width:0; overflow-wrap:anywhere; white-space:normal }
.modelrow.current .modeltext { font-weight:600 }
/* **A ROW'S ACTIONS ARE ONE COLUMN AT THE RIGHT, AND ONE DRAWING** (the owner, 2026-11-26). Plain TEXT: no box, no
   border, no icon, one size (--fs-meta), one weight, and the destructive one in the theme's danger ink.
   WHY TEXT AND NOT A TRASH ICON, which is the answer the owner accepted and the reason it is kept in the code:
   delete a model, delete a value and revoke a device have three DIFFERENT consequences, and a trash icon says
   "destroy" to all three - so a person cannot tell what they are about to lose. The WORD says which.
   AND IT IS ONE COLUMN: every row's horizontal padding is 0 and the last action carries none of its own, so the
   column's right edge IS the row's right edge - the same x on a model row, a sensitive row and a device row.
   A VERB FILLS ITS ROW: the row's padding is given back to it as negative margin, so what a thumb presses is the
   whole 44px row while the word draws on the row's own line. */
.modelact, .piirowedit, .piirowdel, .devrowdel { flex:none; display:flex; align-items:center;
  min-height:44px; margin:0; padding:0 var(--sp-1); background:none; border:0;
  color:var(--fg); font-family:inherit; font-size:var(--type-meta); line-height:var(--lh-meta);
  text-decoration:none; cursor:pointer }
.modelact:hover, .piirowedit:hover, .piirowdel:hover, .devrowdel:hover { color:var(--fg) }
/* THE DESTRUCTIVE ONE, IN RED - and only where the press really takes something away. edit is not one of those:
   it is a row action like a model's, so it takes this column's muted ink and nothing else. */
.modelact.modeldel, .piirowdel, .devrowdel { color:var(--danger-fg) }
.modeldel:hover, .piirowdel:hover, .devrowdel:hover { color:var(--danger-fg) }
/* **A BLOCK ACTION IS A ROW AT THE END OF THE LIST** (the owner, 2026-11-26): add a model and revoke all ADD
   or CLEAR rows, so they wear the list's own row - the same hairline, the same 44px, the same padding, and the same
   LEFT edge as the entries above them - with the words muted, because each is a verb about the list rather than an
   entry in it. Neither of them is a form: add a value is, and its submit is the page's ONE boxed control. */
/* **THE LEFT OF A ROW IS CONTENT AND THE RIGHT IS ACTIONS** (the owner, 2026-11-26, superseding the left-aligned
   block action of the day before): an action that adds or clears rows is an ACTION, so it sits in the same
   right-hand column as edit, delete and revoke - one edge down the page is what makes it scannable.
   AND THE PRESS IS THE ACTION'S OWN BOX, NOT THE ROW'S (his report the same day: pressing the far empty side of
   add a model triggered it, because the button WAS the whole row). So the row is a container that draws the hairline
   and the 44px, and what a thumb can hit is the words plus their padding, on the right. Width = the action's;
   height = the row's. */
.actionrow { display:flex; align-items:center; justify-content:flex-end; box-sizing:border-box;
  min-height:44px; margin:0; padding:var(--sp-3) 0; border-top:1px solid var(--line) }
/* **AND IT CAN BE TAKEN OFF THE SCREEN** (item 22, 2026-11-26): the action IS REPLACED BY ITS FORM, so the row has to
   go when the form comes - and an author display:flex outranks the user agent's [hidden], which is the trap this
   sheet has paid for three times. Named, therefore, rather than hoped for. */
.actionrow[hidden] { display:none }
.blockact { flex:none; display:flex; align-items:center; min-height:44px;
  margin:calc(-1 * var(--sp-3)) 0; padding:0 var(--sp-1); background:none; border:0;
  color:var(--fg); font-family:inherit; font-size:var(--type-meta); line-height:var(--lh-meta);
  text-decoration:none; cursor:pointer }
.blockact:hover { color:var(--fg) }
.blockact:disabled { opacity:.5; cursor:not-allowed }


/* THE CODE IS PRINTED BY LOOMBOT'S OWN TERMINAL, so there is no pairing box to style: a rule for #pairbox or
   .paircode would style markup no page has, and could only be revived by a lie. */

/* ==================================================================================================
   **THE DEVICES** (loom-hq/docs/remote-access.md 7.6; built 2026-10-06): one row per device this machine has ever
   paired, the row this page is being READ FROM marked, a hollow 'revoke' on every live row, no button at all
   on a revoked one, and 'revoke all' under the list as the section's one whole-list verb.

   A REVOKED ROW STAYS ON THE LIST, and that is the design rather than an oversight: devices.ts writes
   revokedAt and never deletes the row, because "which devices have there ever been" is the question you
   ask AFTER a phone is lost, and a row that vanished would answer it with silence. So a revoked row is drawn
   muted, says when it was revoked in its own words, and carries nothing to press - the words and the absent
   button say the same thing twice, which is what makes it readable without the colour.

   IT WEARS ITS OWN NAMES AND NOT THE MODEL LIST'S. A .provrow here would say 'this is a configured model',
   and the two shapes differ anyway: the model's row carries a name, a protocol and three verbs, the device's
   carries a label, two dates, an address and one verb.

   NOTHING HERE NEEDS A [hidden] LINE OF ITS OWN, which is worth stating because this page has paid for that
   trap twice (#provform, .provservicemenu, and .renamescrim before them - an author display rule
   outranks the user agent's [hidden] { display:none } whatever the specificity). Every element this section
   toggles by the attribute is a .provnote paragraph, and .provnote sets no display at all, so the UA's
   rule is the only one in play. The one element here that DOES set a display - #devwrap/.fieldcol - is
   never hidden.
   ================================================================================================== */
/* **NO GAP AND NO BOX: THE DEVICE LIST IS A LIST OF ROWS** (the owner, 2026-11-26). A device row was a CARD - its
   own border all round, its own radius, its own background - so the page drew a model as a line with a rule above
   it and a device as a floating box, and a person read two kinds of thing where there is one. The shape is
   .modelrow's, up beside the sensitive rows; what is left HERE is the column and the row's own two blocks of words. */
#settingsdevices .devlist { display:flex; flex-direction:column }
/* THE TWO LINES OF A DEVICE ROW: the name it paired with, and the sentence that dates it. */
.devrowmain { flex:1 1 auto; min-width:0; display:flex; flex-direction:column; gap:var(--sp-1) }
/* THIS BROWSER -- the row the request came from, which is also the row whose revocation is a LOGOUT. Marked
   by its BORDER and by its NAME, and both are the same fact: the script writes 'this browser' where every
   other row carries the name it paired with (2026-11-06, card t20261106-151811-c2ab - there used to be a
   second word beside a guessed name, which said the same thing twice and said the wrong thing first). The
   border alone would be unreadable-out-loud, which is why the running model row is marked twice as well. */
/* A REVOKED ROW IS THE RECORD, NOT A LIVE ROW, and it has to READ as one at a glance: the name is muted and
   the border is DASHED, so the reading does not rest on colour alone; the absent button is the third signal,
   and the row's own words say 'no longer accepted'. THE META LINE KEEPS ITS COLOUR - that is where the pairing
   date and the last use are, which is what somebody comes to this page for after losing a phone, and it is the
   one part of a dead row still worth reading closely. */
/* A REVOKED ROW'S HAIRLINE IS DASHED - the one line it has - so the mark is still there without colour. */
.devrow.gone { border-top-style:dashed }
.devrow.gone .devrowname { color:var(--dim) }
.devrowhead { display:flex; align-items:baseline; gap:var(--sp-2); flex-wrap:wrap }
.devrowname { color:var(--fg); font-weight:600; overflow-wrap:anywhere }
.devrowmeta { font-size:var(--type-meta); line-height:var(--lh-meta); color:var(--dim);
  overflow-wrap:anywhere }
/* THE ONE VERB'S COLUMN, flat: the wrapper is only where the press sits, and the press itself is a plain text
   action (.modelact's rule, beside the model's) in the theme's danger ink. */
.devrowacts { flex:none; display:flex; align-items:center }

/* **THE SENSITIVE VALUES** (shared/settings_view.ts, SENSITIVE_SECTION; the owner, 2026-11-24). One row per value:
   the name, the marker that replaces it, its shapes - every character but a separator as # - and a delete. The
   row is a LINE rather than a card: it says one fact and a card per value would make a list of four a screen.
   THE SHAPES KEEP THEIR SEPARATORS (white-space:pre), which is the whole point of drawing them: a person
   recognises their own number by where its dashes fall, and nothing else of it is on the screen. A saved value is
   never drawn again, and the form's own box is a PLAIN FIELD (the owner, 2026-11-29: a mask costs a typo in the one
   field where a typo is silent and permanent), so what is typed there is the draft a person is checking. */
/* A ROW IS TWO THINGS AND NOT THREE (the owner, 2026-11-25). It used to be a WRAPPING flex line - the name and its
   marker, then the shapes, then delete - so the delete fell under the row on a line of its own while the model
   block put edit delete at the row's right, and the same page had two placements for a row action. It is now the
   row's OWN COLUMN (.piirowmain: the name and marker on one line, the shapes under it) with the delete outside it,
   at the right, in the model row's own place. The row's padding is the page's one gap, as the model's is, so the two
   lists are laid out by one rule. */
/* THE SHAPE IS THE PAGE'S ONE ROW (.modelrow's rule, above): a hairline, the page's gap as the padding, and the
   delete in the column at the right. What is left here is the two things THIS row says. */
.piirowmain { flex:1; min-width:0; display:flex; flex-direction:column; gap:var(--sp-1) }
.piihead { display:flex; align-items:baseline; flex-wrap:wrap; gap:var(--sp-2); min-width:0; margin:0 }
.piiname { color:var(--fg) }
.piiplace { color:var(--dim2); font-size:var(--type-meta); line-height:var(--lh-meta) }
.piishapes { display:flex; flex-wrap:wrap; gap:var(--sp-2); margin:0; color:var(--dim);
  font-size:var(--type-meta); line-height:var(--lh-meta) }
.piishape { white-space:pre }
/* and its delete is the page's one row action: plain text, danger ink, the same right edge as the model's */


/* ==================================================================================================
   **THE ONE CARD** (client/panel.js dialogBuild; the owner, 2026-11-28): every dialog in this tree is THIS one
   -- a session's rename, a session's model, a model, a value, and every destructive confirm -- and its markup is
   built in exactly one function, so there is no second drawing of a card to drift from this one.

   IT IS CENTRED IN WHAT THE PERSON CAN SEE, and that is the bug it replaces. The settings sheet before it was
   pinned to the BOTTOM of the page's own scroll box with align-items:flex-end, so a phone's keyboard -- which
   shrinks visualViewport and not the layout viewport -- pushed it, and the two controls on it, under the keys.
   The cover below is position:fixed and client/panel.js dialogFit writes its top and bottom in pixels from
   the VISUAL viewport, so the card is centred in the visible band and its max-height:100% is 100% of that band:
   the BODY gives way and the two controls stay where a thumb is.

   A COLUMN, and the two halves of it behave differently: the title, a body that SCROLLS, and an action row that
   never scrolls -- so a form with nine fields on a phone with the keyboard up still has cancel and save on the
   screen. min-height:0 is the one that makes max-height mean something: a flex item's automatic minimum
   height is its content's, so the card would otherwise grow past the screen and hang its action row below the
   fold.

   NO Z-INDEX, like every other overlay in this tree: the cover is the LAST child of <body>, so document order
   paints it over #top, #app, #scrim, #panel and the settings page, and tests/web_test.ts keeps pinning the zero.

   [hidden] HAS TO BE NAMED -- the trap this stylesheet has paid for five times: this rule is display:flex, which
   outranks the user agent's own [hidden] { display:none }, so #dialog[hidden] is spelled below. */
.dialogcover { position:fixed; left:0; right:0; top:0; bottom:0; display:flex; align-items:center;
  justify-content:center; padding:var(--sp-3); box-sizing:border-box }
#dialog[hidden] { display:none }
.dialogscrim { position:absolute; left:0; right:0; top:0; bottom:0; background:rgba(0,0,0,.5) }
.dialogcard { position:relative; display:flex; flex-direction:column; box-sizing:border-box;
  min-height:0; width:100%; max-width:32rem; max-height:100%; padding:var(--sp-3);
  background:var(--bg); color:var(--fg); border:1px solid var(--line-hover); border-radius:12px;
  box-shadow:0 10px 30px rgba(0,0,0,.35) }
/* THE TITLE IS THE ACTION PLUS ITS SUBJECT (delete sin, edit GLM-5.3-Flash), so it takes the page's label size and
   nothing louder: a heading here would be a second heading on a page that has one. */
.dialogtitle { margin:0; font-size:var(--type-label); line-height:var(--lh-label); color:var(--fg) }
/* THE BODY SCROLLS AND THE ACTION ROW DOES NOT. overscroll-behavior is what stops a body scrolled to its end from
   carrying the gesture into the page behind it - the other half of that guard is client/panel.js's wheel handler,
   which is what stops a wheel over the SCRIM from doing the same. */
.dialogbody { display:flex; flex-direction:column; gap:var(--sp-3); min-height:0; overflow-y:auto;
  overscroll-behavior:contain; padding:var(--sp-3) 0 }
/* TWO CONTROLS, cancel THEN the action, at the right: the same pair in every mode, and nothing else in the row. */
.dialogacts { display:flex; align-items:center; justify-content:flex-end; gap:var(--sp-2);
  padding:var(--sp-2) 0 0; border-top:1px solid var(--line) }
/* CANCEL IS A WORD AND THE ACTION IS THE PAGE'S ONE BOX -- the rule the owner gave for the whole page: a BOX means
   "this decides something", and it is the action row of a dialog and nothing else; INK means "this does something
   to the row it sits in". Scoped through the cover's id so the box cannot lose to a page's text rule. */
.dialogno { flex:none; display:flex; align-items:center; min-height:44px; margin:0;
  padding:0 var(--sp-2); background:none; border:0; color:var(--fg); text-decoration:none;
  font-family:inherit; font-size:var(--type-body); line-height:var(--lh-body); cursor:pointer }
.dialoggo { flex:none; padding:var(--sp-1) var(--sp-3); border-radius:6px; cursor:pointer;
  background:var(--bg); color:var(--fg); border:1px solid var(--line); text-decoration:none;
  font-family:inherit; font-size:var(--type-body); line-height:var(--lh-body) }
.dialoggo:hover { border-color:var(--line-hover) }
/* A BOXED CONTROL IS NEVER UNDERLINED, IN ANY STATE (the owner, 2026-11-26: the save control came out of the card
   with a line under it). On iOS a hover state STICKS after a tap, so an underline that arrives on hover can leave
   a box looking like a link with no way to unlook. Stated for every state rather than argued out of whichever rule
   happens to win. */
.dialoggo, .dialoggo:hover, .dialoggo:active, .dialoggo:focus {
  text-decoration:none }
/* AND RED ONLY WHERE THE PRESS TAKES SOMETHING AWAY: delete, revoke, and the whole list's revoke all. */
.dialoggo.danger { color:var(--danger-fg); border-color:var(--danger-fg) }
.dialoggo.danger:hover { color:var(--danger-fg); border-color:var(--danger-fg) }
/* ONE SENTENCE, AND ONLY A CONFIRM HAS ONE: what is lost, in a meta line, because it is read once and pressed
   past. It rests on the user agent's [hidden] rule as every .provnote does - the class sets no display. */
.dialogloss { margin:0 }
/* THE PAGE'S OWN FIELDS, WHILE THE CARD HAS THEM: .fieldcol is the shared column primitive (SHELL_CSS, which the
   two field groups already wear) and the closed state is the family list above (#provform[hidden], #piiadd[hidden]),
   so the only rule left here is the one bare text field a dialog of its own carries -- a session's name. */
.rename { width:100%; box-sizing:border-box; font:inherit; font-size:var(--type-body);
  color:var(--fg); background:var(--bg); border:1px solid var(--line-hover); border-radius:4px;
  padding:var(--sp-1) var(--sp-2); text-overflow:clip; white-space:pre }
/* THE MODEL PICKER'S OWN COLUMN (client/panel.js modelBody): the card's body is generic, so the spacing of what a
   picker puts in it is this class's. */
.modelpickbody { display:flex; flex-direction:column; gap:var(--sp-2) }
/* AND THE PAGE'S OWN SCROLL BOX STOPS WHILE THE CARD IS UP, for the scrolls a wheel guard cannot see - a
   keyboard's PageDown, a scrollbar drag on a desktop. */
body[data-dialog="on"] #settingspage { overflow:hidden }
#settingspage[data-sheet="on"] { overflow:hidden }
`;
