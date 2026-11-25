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
export const PANEL_CSS = `
/* THE PANEL IS CHROME TOO, so a row's name is the size of the row's verbs: it inherited the body's 16px and
   sat beside 11px ones, which is the same step-nobody-chose the top row had. Its own meta is 12px below. */
#panel { position:fixed; left:0; top:0; bottom:0; width:248px; box-sizing:border-box; overflow-y:auto;
  font-size:var(--fs-ui);
  background:var(--panel); border-right:1px solid var(--line); padding:var(--sp-3) var(--sp-3) }
#panel h2 { margin:var(--sp-1) var(--sp-2) var(--sp-3); font-size:var(--fs-meta); letter-spacing:.08em; text-transform:uppercase;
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
#panel .open { display:block; box-sizing:border-box; width:100%; margin:var(--sp-3) 0; padding:var(--sp-2); cursor:pointer;
  text-align:center; text-decoration:none;
  background:var(--bg); color:var(--fg); border:1px solid var(--line-hover); border-radius:6px;
  font:inherit; font-size:var(--fs-ui) }
#panel .open:hover { border-color:var(--fg) }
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
/* THE RENAME MODAL, and why the field is out here rather than in the row (Xiaohu, 2026-10-02).
   THE MEASUREMENT. The in-row box was in the DOM, focused, and holding the right value, and it was
   UNREADABLE: Chrome and Safari both painted the row as a name-shaped field containing a bare "...". The
   cause was INHERITANCE and not a missing rule -- .ws .name above carries text-overflow:ellipsis and
   white-space:nowrap, and BOTH ARE INHERITED PROPERTIES, so the box nested inside that span inherited them:
   hand a browser a value wider than the field, an ellipsis, and no room for any of the text, and it paints
   the field as the ellipsis ALONE (measured on the real page over CDP: value "open the readme.md of the loom
   project", rect 145x25, focused, computed text-overflow:ellipsis).
   SO THE FIELD IS OUT OF THAT TREE ENTIRELY: a dialog appended to the END of <body>, whose only ancestor is
   <body> itself. The carrier of the bug went with the box; what is pinned HERE is the other half of the fix,
   that nothing above this field can set its font, its width or its overflow again.
   A DEFINITE WIDTH on the card, on purpose: a field sized by whatever it happens to be nested in is the
   class of bug this replaces. A min-width with a max-width, so it is never narrower than a usable field and
   never wider than the screen it is on.
   NO Z-INDEX, like everything else on this page: it is the LAST child of <body>, so document order paints it
   over #top, #app, #scrim and #panel -- the same trick the app menu uses, and what lets tests/web_test.ts
   keep pinning the zero. It also never sits inside the panel, so the phone query that sizes the panel's own
   controls is not what sizes it: #renamebox is, in SHELL_CSS, beside #in.
   THE .shut CLASS IS THE CLOSED STATE, and a class rather than the hidden attribute: this rule is display:flex,
   which outranks the user agent's [hidden] rule, so the attribute would need a line of its own here (as
   #menubadge did). */
.renamescrim { position:fixed; left:0; right:0; top:0; bottom:0; display:flex; align-items:center;
  justify-content:center; background:rgba(0,0,0,.5) }
.renamescrim.shut { display:none }
.renamecard { display:flex; flex-direction:column; gap:var(--sp-2); box-sizing:border-box;
  min-width:18rem; max-width:min(90vw,30rem); padding:var(--sp-3); border-radius:8px;
  background:var(--bg); color:var(--fg); border:1px solid var(--line-hover);
  box-shadow:0 10px 30px rgba(0,0,0,.35); font-size:var(--fs-ui) }
.renamecard label { font-size:var(--fs-meta); letter-spacing:.08em; text-transform:uppercase; color:var(--dim) }
/* THE FIELD SETS ALL THREE PROPERTIES THE ROW'S SPAN USED TO SET FOR IT -- width, text-overflow and
   white-space -- instead of inheriting any of them. text-overflow:clip is the one that was measured; here it
   is the dialog's own rule and not a patch for an inherited one. */
.renamecard input { width:100%; box-sizing:border-box; font:inherit; font-size:var(--fs-ui);
  color:var(--fg); background:var(--bg); border:1px solid var(--line-hover); border-radius:4px;
  padding:var(--sp-1) var(--sp-2); text-overflow:clip; white-space:pre }
/* THE TWO WAYS OUT ARE BUTTONS, because a phone has no Escape key. */
.renameacts { display:flex; gap:var(--sp-2); justify-content:flex-end }
.renameacts button { font:inherit; font-size:var(--fs-ui); padding:var(--sp-1) var(--sp-3); border-radius:6px;
  cursor:pointer; background:var(--bg); color:var(--dim2); border:1px solid var(--line) }
.renameacts button:hover { color:var(--fg); border-color:var(--line-hover) }
/* THE MODEL DIALOG: which model THIS session resumes on (Xiaohu, 2026-10-11). The same scrim-and-card shape
   as the rename dialog, for the same reasons -- it is a dialog over the page rather than a control inside the
   row, it is the LAST child of <body> so document order paints it over everything, and NO Z-INDEX anywhere
   (tests/web_test.ts pins the zero). What differs is what is inside it: a LIST of candidates rather than a
   field, so the card keeps a definite width and the list scrolls inside it instead of growing the card off a
   phone screen. THE .shut CLASS IS THE CLOSED STATE, as there: this rule is display:flex, which outranks the
   user agent's [hidden] rule. */
.modelscrim { position:fixed; left:0; right:0; top:0; bottom:0; display:flex; align-items:center;
  justify-content:center; background:rgba(0,0,0,.5) }
.modelscrim.shut { display:none }
/* THE SETTINGS VIEW, ON THE RELAY CLIENT (card t20261019-055724-c662): the model section in a card, opened
   by the sidebar's control because THAT origin has no settings page to walk to (shared/settings_view.ts argues
   it). Same scrim-and-card shape as the two dialogs above, and the same .shut class for the closed
   state -- this rule is display:flex, which outranks the user agent's own [hidden] one. WHAT IS DIFFERENT
   IS THE HEIGHT: the model form is nine fields and a list, so the card is bounded to the viewport and
   scrolls INSIDE instead of growing off a phone screen; and it carries the section's own column
   (#settingsmodels, below) rather than a width of its own. */
.viewscrim { position:fixed; left:0; right:0; top:0; bottom:0; display:flex; align-items:center;
  justify-content:center; background:rgba(0,0,0,.5) }
.viewscrim.shut { display:none }
/* *** SETTINGS IS A SCREEN, NOT A DIALOG OVER THE CONVERSATION (Xiaohu, 2026-10-21). *** The scrim and
   the card above are the two small dialogs' shape - rename and the model form - and they are right for
   those: each is a question about one row, answered and gone. Settings is not a question, it is a place:
   Xiaohu asked why it was a modal when the client is one page, and the answer is that it should not be.
   THIS VIEW ALONE takes the whole screen and paints over the transcript, so there is nothing behind it to
   be distracted by, and closing it is leaving it. The other two keep the card, the scrim and the shadow. */
#settingsview { background:var(--bg) }
#settingsview .viewcard { width:100%; max-width:none; max-height:none; height:100%; border:0;
  border-radius:0; box-shadow:none }
.viewcard { display:flex; flex-direction:column; gap:var(--sp-2); box-sizing:border-box;
  width:min(92vw,34rem); max-height:min(88vh,44rem); overflow:auto; padding:var(--sp-3); border-radius:8px;
  background:var(--bg); color:var(--fg); border:1px solid var(--line-hover);
  box-shadow:0 10px 30px rgba(0,0,0,.35); font-size:var(--fs-ui) }
/* THE SHEET'S OWN HEADER (shared/settings_view.ts, VIEW_HEADER; card t20261028-223848-8416): the mark, the
   name, and the one way out, in ONE element, because the sheet covers the page's top row and a phone would
   otherwise be looking at an anonymous screen. It is the card's FIRST ROW and it is IN THE FLOW - not
   pinned, not overlaying - so it cannot sit on top of the first control below it, and the card stays the one
   thing that scrolls. Nothing here sets a z-index: neither page sets one anywhere (tests/web_test.ts pins
   the zero), and an in-flow first row needs none.
   THE MARK IS SIZED HERE, not in the drawing: the SVG carries width/height 128 as its authored size, and the
   sizes this page spends are RULES' work - 16px in the top row (web_shell_css.ts #menu svg), 1.15em in the
   welcome heading. 20px is the icon button's own glyph size, which is the family this header belongs to.
   AND ITS COLOUR IS THE HEADER'S: the glyph keeps stroke=currentColor (brand_icon.ts), so var(--fg) here is
   what makes one drawing legible in both schemes - the measured alternative, an SVG loaded as an image,
   resolves currentColor to its own fallback and is invisible on a dark page.
   NO BACKTICKS ABOVE OR BELOW: this comment is inside the sheet's own template literal, where one would end
   the string and make everything after it unparseable. */
.viewhead { display:flex; align-items:center; gap:var(--sp-2); flex:none; color:var(--fg);
  font-size:var(--fs-meta); letter-spacing:.08em; text-transform:uppercase }
.viewhead .viewmark { display:flex; flex:none; color:var(--fg) }
.viewhead .viewmark svg { display:block; width:20px; height:20px }
.viewhead .viewname { flex:1; min-width:0; color:var(--dim) }
.modelcard { display:flex; flex-direction:column; gap:var(--sp-2); box-sizing:border-box;
  min-width:18rem; max-width:min(90vw,30rem); padding:var(--sp-3); border-radius:8px;
  background:var(--bg); color:var(--fg); border:1px solid var(--line-hover);
  box-shadow:0 10px 30px rgba(0,0,0,.35); font-size:var(--fs-ui) }
.modeltitle { font-size:var(--fs-meta); letter-spacing:.08em; text-transform:uppercase; color:var(--dim) }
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
.modellist { display:flex; flex-direction:column; gap:var(--sp-1); max-height:40vh; overflow:auto }
/* ONE CANDIDATE: the name, and the three facts that tell two entries apart under it. */
.modelopt { display:flex; flex-direction:column; gap:var(--sp-1); width:100%; box-sizing:border-box;
  text-align:left; font:inherit; font-size:var(--fs-ui); padding:var(--sp-1) var(--sp-2); border-radius:6px;
  cursor:pointer; background:var(--bg); color:var(--fg); border:1px solid var(--line) }
.modelopt:hover { border-color:var(--line-hover) }
/* THE PICK, marked twice: the tint and border draw it, and the WORD beside it says it (colour alone is not
   something a screen reader can hear - the same rule the settings page's running row follows). --panel rather
   than --bg, so the row reads as raised inside the card. */
.modelopt.chosen { border-color:var(--line-hover); background:var(--panel) }
/* WHAT IS RUNNING NOW, when it is NOT the pick (card t20261109-101443-b052): drawn with a DASHED border rather
   than the tint, because the two marks are two different facts and the one thing a person must be able to tell
   at a glance is which row is the choice and which is the fact. Never drawn together with .chosen on one row
   - modelMarks draws one mark when the two facts are one (client/panel.js). */
.modelopt.running { border-style:dashed }
.modeloptuse { color:var(--dim2); font-size:var(--fs-meta); letter-spacing:.08em; text-transform:uppercase }
.modeloptmeta { color:var(--dim); font-size:var(--fs-meta) }
.modelwait { color:var(--dim); font-size:var(--fs-meta) }
/* THE REFUSAL, in the dialog and in the panel's own error colour (.err is SHELL_CSS's). An empty line takes
   no room and draws nothing, so a dialog that has nothing to say is a dialog with no gap in it. */
.modelmsg { margin:0; font-size:var(--fs-meta) }
.modelmsg:empty { display:none }
.modelacts { display:flex; gap:var(--sp-2); justify-content:flex-end }
.modelacts button { font:inherit; font-size:var(--fs-ui); padding:var(--sp-1) var(--sp-3); border-radius:6px;
  cursor:pointer; background:var(--bg); color:var(--dim2); border:1px solid var(--line) }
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
#panel #provbtn, #panel #provhere { overflow:hidden; text-overflow:ellipsis; white-space:nowrap }
/* The one line beside the control, shown by the script only while nothing resolves: it says on the panel
   what the settings page will also say, so a first-run user is not left pressing a door to find out. */
#panel #provhint { margin:0 var(--sp-1) var(--sp-2) }
/* THE SETTINGS PAGE'S OWN COLUMN, and it is a plain <main>: SHELL_CSS gives main the room the panel occupies
   on a desktop and makes it full width under 720px, which is the whole reason this content is not inside
   #panel. It is a column on the SPACING SCALE (SHELL_CSS's --sp-4) rather than on 8px invented here - the
   section's own blocks, and the field rows inside the form, are one rhythm - and the measure is capped because
   every field here is a line of text and a long line of text is hard to read.
   **AND THE DAEMON'S SECTION IS IN THE SELECTOR RATHER THAN BESIDE IT** (Xiaohu, 2026-10-05): its note and
   its button were direct children of <main>, which none of this reaches, and the note - white-space:pre-wrap,
   so its long line is kept whole - ran to the viewport's edge instead of wrapping in the column. */
#settingsmodels, #settingsdaemon, #settingsdevices { display:flex; flex-direction:column; gap:var(--sp-4); max-width:34rem }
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
#provform[hidden], #provlistwrap[hidden], #provkeys[hidden], #provsave[hidden], #provcancel[hidden],
#provurlrow[hidden], #provcodex[hidden], #provcodexgo[hidden] { display:none }
/* ONE SECTION PER THING IT CONFIGURES, separated by space and a rule rather than by nesting. */
#settings section + section:not(#settingsdaemon) {
  margin-top:var(--sp-5); padding-top:var(--sp-5); border-top:1px solid var(--line)
}
/* THE DAEMON'S PAIR KEEPS THE SPACE AND DROPS THE LINE: it is the machine's own control rather than a third
   thing to configure, and in a RELEASE the pair is there but EMPTY (settings_view.ts says why), so the rule
   above would draw a hairline over nothing. It is out of that selector and carries the SAME STEP as its
   margin-top, so two sections are one rhythm apart either way - and 0 would put the note flush against the
   form's own save/verify strip. */
#settingsdaemon { margin-top:var(--sp-5) }
/* **THE SHEET'S DISCLOSURES** (the owner, 2026-10-31: "也是字太多，不清晰。"): a section's paragraphs of
   EXPLANATION sit behind a <details> whose summary is the fact (shared/settings_view.ts says which ones and
   why). It is the platform's own disclosure - no script, no dependency, and the closed one is still bytes in
   the answer - so all this file owes it is the shape: a quiet label in the notes' own voice, in the sheet's
   spacing, and a tap target a thumb can find.
   THE SUMMARY KEEPS ITS MARKER AND ITS CURSOR: a summary with list-style:none is a label that looks like
   nothing and behaves like a control, which is the one way a disclosure can be LESS clear than the
   paragraph it replaced.
   NO DISPLAY IS SET ON .provnote OR ON ANY ID HERE, on purpose: the family rule is that a script hides those
   with [hidden] and nothing else (tests/web_test.ts holds it), and a display rule would be the trap that
   test exists for. A <details> opens and closes its own content with no display of ours at all. */
.settingsabout { margin:0 }
.settingsabout > summary { cursor:pointer; font-size:var(--fs-meta); color:var(--dim);
  padding:var(--sp-2) 0; list-style-position:inside }
.settingsabout > summary:hover, .settingsabout[open] > summary { color:var(--fg) }
.settingsabout > p { margin:var(--sp-2) 0 0 }
/* THE LABEL IS THE CONFIG KEY, so it is written the way the file writes it - lowercase, exactly - in the
   label voice: small and dim, because the field under it is what a person is reading. */
.provlab { margin:0; font-size:var(--fs-meta); color:var(--dim) }
.provfield { width:100%; box-sizing:border-box; font:inherit; font-size:var(--fs-ui); color:var(--fg);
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
.provprotocol { font:inherit; font-size:var(--fs-meta); padding:var(--sp-1) var(--sp-2); border-radius:999px;
  cursor:pointer; background:var(--bg); color:var(--dim2); border:1px solid var(--line) }
.provprotocol:hover { color:var(--fg); border-color:var(--line-hover) }
.provprotocol.on { color:var(--fg); border-color:var(--line-hover); background:var(--you-bg) }
/* THIS SHEET'S OWN WORDS: a refusal, a warning and the override notice are the same weight, and the bad ones
   take the theme's danger colour rather than a shade invented here. */
.provnote { margin:0; font-size:var(--fs-meta); color:var(--dim); white-space:pre-wrap }
.provnote.bad { color:var(--danger-fg) }
/* THE FORM'S OWN VERBS - save writes this entry, verify asks whether what runs answers - ARE THE SHARED
   PRIMITIVES AND NOTHING LOCAL (SHELL_CSS, 2026-10-05): .actrow puts the space ABOVE the strip, which is the
   line maxTokens used to sit against, and .btn is the one button shape. There were three rules here that
   said the same thing as those two, which is how the strip came to have no space above it at all. */
/* A ROW'S 'delete', and it is DESTRUCTIVE, so it takes the theme's danger colour like the daemon control
   below rather than a shade invented here. Hollow and on its label and border only, so it can never read as
   the row's primary verb - which is 'use this'. */
.provrowdel { color:var(--danger-fg); border-color:var(--danger-fg) }
.provrowdel:hover { background:var(--danger-bg); color:var(--danger-fg); border-color:var(--danger-fg) }
/* THE DAEMON'S OWN CONTROL (dev-only), and the other destructive thing on this page: a HOLLOW button - no
   fill at all, so it can never read as the page's primary action, which Save is - with the theme's danger
   colour on its LABEL and its BORDER. It sits in .provdaemon rather than in .acts, so it carries its own
   rule: the .acts rules are scoped to that strip and never reached this button. */
.provdaemon { display:flex; justify-content:flex-end; margin-top:var(--sp-1) }
.provdaemon .act { font:inherit; font-size:var(--fs-ui); padding:var(--sp-1) var(--sp-3); border-radius:6px; cursor:pointer;
  background:none; color:var(--danger-fg); border:1px solid var(--danger-fg) }
.provdaemon .act:hover { background:var(--danger-bg); border-color:var(--danger-fg) }
/* THE FIELD THAT MATTERS (the openai protocol aimed at a server of your own, where the protocol owns no
   endpoint): a brighter border, and nothing else - the placeholder inside it says what it wants. */
.provfield.point { border-color:var(--fg) }
/* A FIELD A SAVE WILL NOT READ IS DISABLED, and it has to LOOK disabled. .btn:disabled says the same thing
   for a button; this one is for a text box, and it stays because a disabled control is the page's grammar
   rather than one state (the box it was written for, #provenv, is enabled now that there is only one key
   source - Xiaohu, 2026-10-05). */
.provfield:disabled { opacity:.5; cursor:not-allowed }
/* **THE LIST OF CONFIGURED MODELS**, and it is what the page leads with: one row per entry, a heading line
   that says the name and marks the default entry - the one a new session would run on - a meta line that
   says the protocol, the model and the endpoint,
   and the row's own two verbs. THE DEFAULT ROW IS MARKED TWICE - the words 'default', which are in the markup,
   so a screen reader hears them, and a brighter border here - because 'which model would a new session run
   on' is the question this list exists to answer, and colour alone is not an answer anybody can read out. */
.provlist { display:flex; flex-direction:column; gap:var(--sp-2) }
.provrow { display:flex; flex-direction:column; gap:var(--sp-1); padding:var(--sp-2) var(--sp-2); border-radius:6px;
  border:1px solid var(--line); background:var(--bg) }
.provrow.default { border-color:var(--fg) }
/* THE ROW THE LAST SAVE WROTE, for the one draw that follows it: the editor closing is what says the save
   happened, and the row it wrote says WHICH one it happened to. The mark is a reply to the press, not a
   status - drawProvider clears it - so it is a border colour here and nothing that has to be timed. */
.provrow[data-saved] { border-color:var(--ok) }
.provrowhead { display:flex; align-items:center; gap:var(--sp-2); flex-wrap:wrap }
.provrowname { color:var(--fg); font-weight:600; overflow-wrap:anywhere }
.provrowuse { font-size:var(--fs-meta); letter-spacing:.08em; text-transform:uppercase; color:var(--fg) }
.provrowmeta { font-size:var(--fs-meta); color:var(--dim); overflow-wrap:anywhere }
/* AND THE WINDOW THE ROW WILL RUN WITH, in the same muted voice as the protocol and the endpoint: it is a
   fact about the entry, not a control. */
.provrowprotocol, .provrowurl, .provrowwin { color:var(--dim2) }
.provrowacts { display:flex; gap:var(--sp-2); justify-content:flex-end }
.provrowpick { font:inherit; font-size:var(--fs-meta); padding:var(--sp-1) var(--sp-2); border-radius:999px; cursor:pointer;
  background:var(--bg); color:var(--dim2); border:1px solid var(--line) }
.provrowpick:hover { color:var(--fg); border-color:var(--line-hover) }
/* THE LIST HALF IS A COLUMN like the rest of the section, so the button under the rows is spaced by the same
   rule as everything else rather than by a margin invented for it alone. The rule lives in SHELL_CSS now
   (.fieldcol) because the form beside it wants exactly it. */
/* THE OFFER UNDER THE ROWS - 'add model' - takes the shared button shape (.btn) and adds ONE thing: it is as
   wide as its label rather than as wide as the column. The room ABOVE it is no longer a margin it carried
   alone: it is a child of a column on the spacing scale, which is what stops it sitting flush against the
   element above it. */
.provadd { align-self:flex-start }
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
#settingsdevices .devlist { display:flex; flex-direction:column; gap:var(--sp-2) }
.devrow { display:flex; align-items:flex-start; gap:var(--sp-3); box-sizing:border-box;
  padding:var(--sp-2) var(--sp-2); border:1px solid var(--line); border-radius:6px; background:var(--bg) }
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
.devrow.gone { border-style:dashed }
.devrow.gone .devrowname { color:var(--dim) }
.devrowmain { flex:1 1 auto; min-width:0; display:flex; flex-direction:column; gap:var(--sp-1) }
.devrowhead { display:flex; align-items:baseline; gap:var(--sp-2); flex-wrap:wrap }
.devrowname { color:var(--fg); font-weight:600; overflow-wrap:anywhere }
.devrowmeta { font-size:var(--fs-meta); color:var(--dim); overflow-wrap:anywhere }
.devrowacts { flex:0 0 auto }
/* 'revoke' IS DESTRUCTIVE, so it takes the theme's danger colour the way the model row's 'delete' and the
   daemon's own control do - hollow, on its LABEL and its BORDER only, so it can never read as this page's
   primary action, which is Save one section up. */
.devrowdel { color:var(--danger-fg); border-color:var(--danger-fg) }
.devrowdel:hover { background:var(--danger-bg); color:var(--danger-fg); border-color:var(--danger-fg) }
/* 'revoke all' IS THE WHOLE-LIST VERB and the most destructive control on this page after the daemon's own:
   the same shape and the same colour, and :enabled on the hover because this one is DISABLED in the served
   bytes and whenever the answer counts no live device - a hover that lights up a control that cannot fire is
   the same lie as a disabled control that looks pressable. */
.devrevokeall { color:var(--danger-fg); border-color:var(--danger-fg) }
.devrevokeall:hover:enabled { background:var(--danger-bg); color:var(--danger-fg); border-color:var(--danger-fg) }


/* **THE SETTINGS SHEET'S TWO ROWS** (shared/settings_view.ts settingsNav; the owner, 2026-11-24). The sheet had
   one thing in it and no place for a second, so its first element was the model SECTION: a heading and a form.
   These two rows are its top level - model, and the private-info page - and the sections follow them.

   THE ROW IS 44px TALL because it is a touch target and not a line of text: every other control in this sheet
   is a field or a button, and a row a thumb has to hit is the one thing here that is neither. The rows are one
   box with a divider between them rather than two boxes with a gap, which is what makes them read as a list of
   places rather than as two disconnected buttons.

   THE VALUE IS THE SHEET'S ONLY ELLIPSIS, and it is on the model row alone: a model id is long, and the row
   must not wrap or grow the sheet for it. */
.settingsnav { display:flex; flex-direction:column; flex:none; box-sizing:border-box;
  border:1px solid var(--line-hover); border-radius:8px; overflow:hidden }
.settingsrow { display:flex; align-items:center; gap:var(--sp-2); box-sizing:border-box; min-height:44px;
  padding:0 var(--sp-3); color:var(--fg); text-decoration:none; font-size:var(--fs-ui) }
.settingsrow + .settingsrow { border-top:1px solid var(--line) }
.settingsrow:hover { background:var(--you-bg) }
.settingsrowname { flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap }
.settingsrowvalue { flex:none; max-width:55%; min-width:0; overflow:hidden; text-overflow:ellipsis;
  white-space:nowrap; color:var(--dim); font-size:var(--fs-meta) }

/* **THE PRIVATE-INFO PAGE** (shared/pii_view.ts; the owner, 2026-11-24). It takes the screen exactly as the
   settings sheet does - one rule per id, for the reason #settingsview's own rule gives: this is a PLACE and not
   a dialog over the conversation, so there is nothing behind it to be distracted by. */
#piiview { background:var(--bg) }
#piiview .viewcard { width:100%; max-width:none; max-height:none; height:100%; border:0;
  border-radius:0; box-shadow:none }
/* ONE ENTRY: the name and its marker on a line, then the SHAPES - every character but a separator as # - and
   the delete. The shapes keep their separators (white-space:pre), which is the whole point of drawing them: a
   person recognises their own number by where its dashes fall, and nothing else of it is on the screen. */
.piientry { display:flex; flex-direction:column; gap:var(--sp-1); padding:var(--sp-2) 0;
  border-top:1px solid var(--line) }
.piientry:first-child { border-top:0 }
.piihead { display:flex; align-items:baseline; flex-wrap:wrap; gap:var(--sp-2); margin:0 }
.piishapes { display:flex; flex-wrap:wrap; gap:var(--sp-3); margin:0; color:var(--dim);
  font-size:var(--fs-meta) }
.piishape { white-space:pre }

`;
