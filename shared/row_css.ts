// THE ROW'S STYLE, AND ONLY THE ROW'S - one sheet, two homes (owner, 2026-11-29: `面板的组件用到其他页面上`).
//
// WHY IT MOVED OUT OF `web_panel_css.ts`: the panel draws a session row, and so does the account's sessions page,
// and the two were the same drawing with two stylesheets. A rule that both pages need belongs where both can read
// it: this file is imported by `web_panel_css.ts` (the panel) and by loom-hq's `apps/shared/page.css` (the account),
// so a row's padding, its hover, its action strip and its open menu are stated ONCE.
//
// WHAT IS NOT HERE: anything that is about the PANEL rather than about a row - the list's gap between groups, the
// 'no sessions yet' line, the sheet's anchoring. Those stay in `web_panel_css.ts`.
//
// THE TOKENS IT READS (`--sp-2`, `--fs-meta`, `--line-hover`, `--danger-fg`, `--you-bg`) are the theme's, and both
// pages carry the theme (`loom/shared/theme.ts`), so a row looks the same in both.

export const ROW_CSS =
  `/* THE ROW is a box holding a LINK and the row's actions as SIBLINGS — not buttons inside the link, which is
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
   inside the same visible button - and .rowacts takes that padding back on its sides and its bottom, because the
   strip's own padding is what the fill below has to cover. THE NUMBERS ARE THE SPACING SCALE'S (--sp-2, since
   2026-10-05): a hand-invented 7 top / 8 sides / 6 bottom, now 8px all round - the same shape, a pixel or two
   rounder. Putting the padding back on .wsrow brings the reported bug straight
   back, and moving .rowacts inside the anchor would make the row swallow the action clicks — both are pinned in
   tests/loombot_panel_test.ts. */
/* **A GRID TRACK IS minmax(0, 1fr), NOT 1fr** (2026-12-01, measured in Chrome: the panel rows came out 223px wide in a 223px list while
   their link and action strip were 341px and 361px, so both ran past the drawer edge and the list grew a scrollbar). 1fr is
   minmax(auto, 1fr), and the AUTO floor is the widest thing in the column; a zero floor is what a column of rows wants, and the
   name line own min-width:0 and ellipsis then decide how it narrows. */
.wsrow { padding:0; margin-bottom:var(--sp-1); border:1px solid transparent; border-radius:6px;
  display:grid; grid-template-columns:minmax(0, 1fr); grid-template-areas:"content" "acts" }
.wsrow:hover { border-color:var(--line-hover) }
.wsrow.here { background:var(--you-bg); border-color:var(--line-hover) }
/* THE LINE between the running group and the closed group (drawPanel draws it only when both have rows). The
   panel's own hairline colour and nothing louder: it separates, it does not announce. */
.wsgap { border-top:1px solid var(--line); margin:var(--sp-2) var(--sp-2) }
.ws { display:block; padding:var(--sp-2) var(--sp-2) var(--sp-2); color:var(--fg); text-decoration:none }
/* **THE ROW IS A GRID OF TWO COLUMNS: THE STATUS, THEN THE CONTENT** (owner, 2026-12-01: 最左边一个optional的状态列). A row
   with no status draws no column - the grid first column is only there when the caller put something in it,
   which is what the has() selector asks. The content column is the link, and the action line sits under both,
   at the content column left edge. */
.wsrow:has(> .rowstatus) { grid-template-columns:auto minmax(0, 1fr); grid-template-areas:"status content" "acts acts" }
.wsrow > .rowstatus { grid-area:status; display:flex; align-items:flex-start; padding:var(--sp-2) 0 var(--sp-2) var(--sp-2) }
.wsrow > .ws { grid-area:content }
.wsrow > .rowacts { grid-area:acts }
.ws .rowname { display:flex; align-items:baseline; gap:var(--sp-2) }
/* **A ROW'S NAME IS THE ROW'S TEXT, AT THE ROW'S OWN WEIGHT** (owner, 2026-11-30, comparing the traces page with
   the settings page: the traces rows were BOLD and the model rows were not). The weight was never the row's - it
   came from the account sheet's own rowname rule (font-weight 600), a rule for a different row, which the
   panel's row inherited the moment both pages drew it. A row's name is normal weight, and a row that is the
   CURRENT one says so with weight (the model list's current row is the precedent). */
/* **THE NAME IS A LINE OF ITS OWN, WITH THE DOT BESIDE THE WORDS** (owner, 2026-11-30, from a phone: the dot sat on a line ABOVE the name). The dot was a child of .name, and .name is a flex ITEM of .rowname with overflow:hidden - so the dot, an inline-block inside a block that is a flex item, was laid out on its own line by the ellipsis rule. The dot is flex:none and the words take the rest, which is the shape every other row on the product has. */
.ws .rowname .name { display:flex; align-items:center; gap:var(--sp-1); flex:1 1 auto; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-weight:400 }
.wsrow.here .rowname .name { font-weight:600 }
.ws .rowname .status { flex:0 0 auto; font-size:var(--fs-meta); color:var(--dim) }
.ws .rowfacts { font-size:var(--fs-meta); color:var(--dim); overflow:hidden; text-overflow:ellipsis; white-space:nowrap }
.dot { display:inline-block; flex:none; width:7px; height:7px; border-radius:50%; margin-right:var(--sp-1); vertical-align:middle }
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
.rowacts { display:flex; gap:var(--sp-2); padding:0 var(--sp-2) var(--sp-2); justify-content:flex-end }
/* THE STRIP'S EMPTY LEFT SIDE IS PART OF THE ROW'S LINK. Xiaohu, twice: "If I clicked on the black space inside
   a workspace button on the side bar, it doesn't work" -- ac6469e moved the padding onto the anchor and left this
   26px line out, deliberately, and he hit it again the moment he restarted.

   AN IN-FLOW FLEX CHILD, not a stretched overlay, and the reason is the rule above: NO Z-INDEX EXISTS ON THIS
   PAGE (tests/web_test.ts pins it). An absolutely positioned overlay would join the positioned layer, so a LATER
   row's overlay would paint -- and hit-test -- over THIS row's open menu: the 2026-09-23 bug in a new disguise,
   and invisible to a DOM test because nothing about the markup would look wrong. A flex child cannot reach out of
   its own row. It grows into whatever the buttons leave and is the only thing between them and the row's edge.
   THE NEGATIVE MARGINS ARE THE POINT, and a real browser is what found it: a flex child cannot cover its
   PARENT'S padding, so with .rowacts keeping its 8px sides and 8px bottom, elementFromPoint 6px inside the strip
   still answered div.rowacts -- the original bug, eight pixels wide. Pulling the fill out into that padding covers
   it without moving the buttons, which .rowacts's own padding still positions.

   AND THE PULL IS DERIVED, NOT TYPED: calc(-1 * var(--sp-2)) is that same padding NEGATED, so the day the
   strip's padding changes the fill follows it - which is the drift the literal -7px/-8px could not survive.
   (It was a hand-matched literal until 2026-10-05, when the scale rounded the strip's bottom from 7px to 8px
   and the literal would have left a 1px strip of div.rowacts uncovered: the original bug, one pixel wide.) */
/* THE FILL IS THE PANEL OWN NOW, SO ITS NEGATIVE MARGINS HAVE TO REACH THE STRIP THROUGH ONE MORE BOX: the panel hands
   row() a wrapper (.panelacts) and the strip is .rowacts, so the negated --sp-2 on the fill alone stopped at the
   wrapper edge - measured in Chrome as a 12px band of strip that hit nothing. The wrapper takes no room of its own. */
.rowacts > .panelacts { display:flex; gap:var(--sp-2); flex:1 1 auto; align-items:stretch }
.rowacts .fill { flex:1 1 auto; align-self:stretch; margin:0 0 calc(-1 * var(--sp-2)) calc(-1 * var(--sp-2)); text-decoration:none }
/* THE STRIP'S FACE STOPS AT THE STRIP: a CHILD combinator, not a descendant one (card
   t20261021-063446-f637). These three buttons are the row's own, and the menu that opens from the same strip
   is the THEME's (shared/theme.ts, .loom-menu-panel) -- its rows are plain rows with no box of their own. A
   descendant selector reached INTO that menu and drew a bordered box round every item, which is the "every
   item sits in its own box" this card was filed about; the fix is that the strip's rule cannot reach them at
   all, rather than an override that has to win. */
/* ONE MORE LEVEL OF STRIP (2026-12-01): the panel hands its presses to row() inside a wrapper, so a child
   combinator from .rowacts no longer reached them - the trigger came out in the browser own default button face,
   39px tall, inside a 47px strip. Both levels are named; the menu items are still untouched, because neither
   selector reaches into an open sheet. */
.rowacts > .act, .rowacts > .panelacts > .act { font:inherit; font-size:var(--fs-ui); padding:var(--sp-1) var(--sp-2); border-radius:5px; cursor:pointer;
  background:var(--bg); color:var(--dim2); border:1px solid var(--line) }
.rowacts > .act:hover, .rowacts > .panelacts > .act:hover { color:var(--fg); border-color:var(--line-hover) }
.rowacts > .act.danger { color:var(--danger-fg); border-color:var(--danger-bg) }
.rowacts > .act.danger:hover { background:var(--danger-bg); border-color:var(--danger-fg) }
/* THE MENU, and the reason it is a menu rather than three buttons: three verbs open on every row are three
   small targets per workspace, one of them destructive, in the narrowest column on the page. Behind one
   trigger a misclick costs a menu rather than a conversation, and a row is a line shorter.

   NO Z-INDEX, deliberately. The sheet has to cover the rows below it, and it already does: an absolutely
   positioned box paints in the positioned layer, above the in-flow content of later siblings, which is all a
   row is. Adding one looked necessary and would have broken two other pieces of reasoning on this page -- the
   phone bar painting over #panel, and the app panel winning because it is LAST in the body -- both of which
   hold only while nothing here has a z-index. tests/web_test.ts keeps it that way. */
.rowacts > .dots { line-height:1; letter-spacing:1px; padding:var(--sp-1) var(--sp-2) }
.rowacts > .act:disabled, .rowacts > .panelacts > .act:disabled { opacity:.45; cursor:default }
.rowacts > .act:disabled:hover, .rowacts > .panelacts > .act:disabled:hover { color:var(--dim2); border-color:var(--line) }
/* ONLY the open row is a containing block. Making every .rowacts relative was the first attempt and a real
   browser showed why it is wrong: positioned boxes paint in tree order, so the NEXT row's ⋯ came out on top
   of this row's open menu, overlapping the word "clear" (photographed, 2026-09-23). Positioned only while
   open, the menu sits above the in-flow rows below it and nothing here needs a z-index.

   NOT called "open": #panel .open is the "open workspace…" button (display:block, width:100%, a border),
   it out-specifies .rowacts, and reusing the word silently turned the action strip into a big empty button --
   invisible to the DOM tests, obvious in a screenshot. tests/web_test.ts ties this name to the CSS. */
.rowacts.menuopen { position:relative }
`;
