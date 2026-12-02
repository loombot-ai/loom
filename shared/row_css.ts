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
/* **THE ROW IS A BOX ONLY WHEN THE CALLER ASKS FOR ONE** (owner, 2026-12-01: 外框默认不要、由调用方加 .boxed). The
   panel's list is rows separated by a hairline and the door's is one box per server; the drawing is the same, so
   the frame is a class rather than a second component. */
.wsrow { padding:0; margin-bottom:var(--sp-1) }
/* **A LIST OF ROWS IS A LIST, AND IT IS ONE COMPONENT** (owner, 2026-12-02: 那不能把ul也写成一个组件吗？叫rowlist？). A page that draws
   rows in a list marks the container rowlist, and this is the whole of what a <ul> would otherwise bring: the browser's
   bullets, its indent, and its margin. The rows themselves are unchanged - a row does not know what it is in. */
.rowlist { list-style:none; margin:0; padding:0 }
/* THE HAIRLINE BETWEEN ROWS IS THE LIST'S, NOT EACH ROW'S (2026-12-02): the first row of a list has nothing above it, so
   every list used to repeat the same first-child exception. A list says it once. */
.rowlist > li + li > .wsrow { border-top:1px solid var(--line) }
/* AND A BOXED LIST IS ONE BOX PER ROW, with the gap between them and no rule. */
.rowlist.boxed > li + li > .wsrow { border-top:0 }
.wsrow.boxed { border:1px solid var(--line); border-radius:6px }
.wsrow.boxed:hover { border-color:var(--line-hover) }
.wsrow.here { background:var(--you-bg); border-color:var(--line-hover) }
/* THE LINE between the running group and the closed group (drawPanel draws it only when both have rows). The
   panel's own hairline colour and nothing louder: it separates, it does not announce. */
.wsgap { border-top:1px solid var(--line); margin:var(--sp-2) var(--sp-2) }
/* **THE ROW'S PRESS IS AN ANCHOR WHEN IT HAS AN ADDRESS AND A BUTTON WHEN IT DOES NOT** (owner, 2026-12-01: 难道没有href的时候
   不应该用<a>？). The two are one drawing, so the button is reset to the anchor's shape rather than wearing the browser's
   own button face: no background, no border, the page's font, and the text starting where the anchor's does. */
.ws { display:block; width:100%; box-sizing:border-box; margin:0; padding:var(--sp-2) var(--sp-2) var(--sp-2);
  background:none; border:0; color:var(--fg); font:inherit; text-align:left; text-decoration:none }
/* **THE ROW IS THREE LINES IN ONE COLUMN: THE HEAD, THE FACTS, THE PRESSES** (owner, 2026-12-01: 先做简单的吧，
   对齐到点的左边缘). It was a grid of a status column and a content column, and an auto-width column is one that can be
   widened by whatever a caller puts in it - measured on the relay's door, a row's name was pushed to zero width and
   its two presses stacked. There is no column to widen here: nothing is sized by its content except the head's own
   three parts, and the name is the only one of them that gives way. */
.wsrow > .ws { padding:var(--sp-2) var(--sp-2) var(--sp-2) }
/* THE HEAD IS ONE FLEX LINE, SO A MARK SITS ON THE NAME'S CENTRE LINE - not on the top of a column, which is the
   dot a person saw sitting high (owner, 2026-12-01, from a picture of the door). */
.wsrow .rowhead { display:flex; align-items:center; gap:var(--sp-2); min-width:0 }
/* **THE STATE CELL IS AS WIDE AS WHAT THE CALLER PUT IN IT, AND NO WIDER** (owner, 2026-12-01: 或者就是不加缩进。那没选中的
   model name前面也不用留白). It is a mark, not a gutter: a row with a dot pays the dot, a row with nothing pays nothing, and
   every name starts at the row's own left edge. A list that needs ONE mark on ONE row puts it where a state WORD goes -
   the head's right end - rather than reserving a column for it. Its contents are centred in it, so a dot and a check
   are one position. */
.wsrow .rowstatus { flex:0 0 auto; display:flex; align-items:center; justify-content:center; min-width:0 }
.wsrow .rowhead .name { flex:1 1 auto; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-weight:400 }
.wsrow.here .rowhead .name { font-weight:600 }
.wsrow .rowhead .status { flex:0 0 auto; font-size:var(--fs-meta); color:var(--dim) }
/* **A MARK THAT IS THE ROW'S OWN ANSWER IS NOT A MUTED WORD** (owner, 2026-12-01: 勾用正文颜色和标题一样大): the model list's
   check says which entry runs, so it wears the title's size and the page's ink rather than the meta size a status
   word wears. */
.wsrow .rowhead .status.strong { font-size:var(--fs-body); color:var(--fg) }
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
/* **THE ACTION LINE IS ONE LINE, ALWAYS** (owner, 2026-12-01: 一旦我点了连接，整个显示都乱了 - two presses stacked).
   It used to wrap because it was drawn in a grid cell a sibling had squeezed; now it is a line of its own, and
   nowrap says so rather than leaving it to the width. */
.rowacts { display:flex; flex-wrap:nowrap; gap:var(--sp-3); padding:0 var(--sp-2) var(--sp-2); justify-content:flex-end }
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
/* ONLY THE OPEN ROW IS A CONTAINING BLOCK (photographed 2026-09-23): positioned boxes paint in tree order, so a
   .rowacts that is relative on EVERY row put the NEXT row trigger on top of this row open menu, over the word
   clear. The class is set by the panel trigger, and it is not called open - #panel .open is the open-workspace
   button and out-specifies .rowacts, which turned the strip into a big empty button in a real browser while
   every DOM assertion still passed. tests/web_test.ts ties the script class name to this rule. */
/* **THE OPEN ROW IS THE CONTAINING BLOCK, AND THE CLASS IS ON THE BOX THE MENU IS HUNG FROM** (2026-12-01, the owner:
   面板上我打不开下拉菜单，我点了…没有打开下拉菜单). The class used to sit on the action line, which is now the slot and not the strip - the
   wrapper the panel builds is what holds the trigger and what the sheet is a child of, so relative on the line left the
   menu positioned against the viewport's first positioned ancestor instead of against the row it belongs to. */
.rowacts > .panelacts.menuopen { position:relative }
.rowacts > .dots, .rowacts > .panelacts > .dots { line-height:1; letter-spacing:1px; padding:var(--sp-1) var(--sp-2) }
.rowacts > .act:disabled, .rowacts > .panelacts > .act:disabled { opacity:.45; cursor:default }
.rowacts > .act:disabled:hover, .rowacts > .panelacts > .act:disabled:hover { color:var(--dim2); border-color:var(--line) }

`;
