// The shell's stylesheet: the ONE sheet both pages interpolate, so the theme, the breakpoints and the
// panel's width are decided in one place rather than in two that drift.
//
// Its own file for the reason every literal in this directory has one: a page's source is a template literal,
// and a stray backtick or ${ in it ends the string and makes everything after it unparseable. Split out of
// web.ts on 2026-09-30, when the home page started interpolating it too.
//
// NOT free, and measured (69.7 KB, 23.9 KB gzipped, taken 2026-10-05): / now serves this sheet where its
// own was 13.5 KB / 5.4 KB. That is paid per navigation, in exchange for one place where a theme or a
// breakpoint is decided.
import { THEME_CSS } from "../shared/theme.ts";
import { PANEL_CSS } from "../shared/web_panel_css.ts";

/**
 * THE ONE SHEET: the theme, the workspace panel, the chrome and each page's own rules, in one string that
 * EVERY page loombot serves interpolates.
 *
 * **Why one.** `/` and `/session/<id>` are two pages of ONE design, and until 2026-09-30 they were two designs:
 * the home page had its own sheet with its own `main { margin-left:248px; max-width:760px }`, and the same
 * workspace list was reached two ways — a phone banner there, a drawer here. The drift was already
 * visible on screen and only the smallest part of it was cosmetic. One string is what makes the two pages
 * share a theme, a panel and a chrome by construction rather than by discipline.
 *
 * **The trade is over, because the second page is** (2026-10-22, card t20261022-043219-09eb). When / was a
 * page of its own it served this sheet and matched only part of it: 69.7KB where its own sheet had been
 * 13.5KB, 23.9KB gzipped where that was 5.4KB (taken 2026-10-05), paid inline on every navigation. / is now
 * the SESSION document with no session in it, so the sheet and the page that matches it are the same size
 * again, and the rules that were only the picker's — #home, .welcome -- went with the page.
 *
 * What is still true and still the reason for ONE sheet: a second sheet is a second place a theme variable, a
 * panel width, a breakpoint or a focus ring gets decided, and the two pages had already drifted with one.
 * Splitting it per page later (one build) is a PERF question and not a correctness one, judged on numbers
 * like those above.
 *
 * **Order inside this file.** This is the first template literal and `PAGE` is the last, which is the rule
 * every `web_*.ts` file beside this one keeps: a stray backtick in a literal can only swallow its way to
 * the next backtick in THIS file, so the fault is reported here rather than in a page. Nothing below holds
 * a backtick or a dollar-brace, and the scripts that need those live in their own files.
 */
export const SHELL_CSS = String.raw`
${THEME_CSS}
/* THREE SIZES, AND THEY ARE NAMED IN THIS FILE'S OWN PALETTE (shared/theme.ts: --fs-body, --fs-ui, --fs-meta).
   Audited 2026-10-01, when the sheet had EIGHT (17/16/15/14/13/12/11/10) and a reviewer could not tell a
   decision from a leftover: one size was a chip's multiply sign, one was the workspace name on a phone only.
   Every declaration in this file and in web_panel_css.ts names one of the three, and web_test.ts fails if a
   fourth size is typed anywhere.

   SIXTEEN IS THE BODY — what you read and type: the transcript, markdown, code, the composer. It is the page's
   own default for two reasons, and the first is measured: Safari on iOS zooms a focused form control whose
   font-size is below 16px and does not restore the scale when focus leaves, so a 14px page made typing on a
   phone zoom in and stay zoomed. The second is that 16px is the web's default of record — browsers default to
   it, Bootstrap and Tailwind both default their body to it, Apple's body-text guidance is nearer 17pt — while
   14px is the size of a dense DESKTOP tool.

   FOURTEEN IS THE CHROME — what you operate: the top row and everything it carries, the workspace panel's rows
   and verbs, the home page's controls. It was 12px in most of those places and 16px in the top row beside
   them, which is the inconsistency this replaced: the row's controls sat two steps below the name they were
   next to.

   TWELVE IS META — deliberately de-emphasised, and it survives as a tier rather than flattening into one size:
   the machine lane (tool results and notices), the status row above the input and the agent count beside it,
   a timestamp, a code block's language label, a tab's status word, the panel's section heading. The status row
   was asked for BOTH ways -- 14 first, then 12 once the tiers had names -- and 12 is the one that leaves it a
   hint rather than a control. Markdown headings stay em-based, so they scale with the BODY instead of needing
   a fourth number.

   A REAL SIZE IS NAMED, never computed inline from another size: that is the mistake this audit exists
   for, so a size that is needed gets a name in theme.ts and an argument beside it here rather than an
   inline calculation. Nothing here is named for a consumer that does not exist: a tier nothing spends is
   not a tier. */
/* THE SPACING SCALE, named here for the same reason the three sizes are: a rhythm written as numbers invented
   per rule is not a rhythm, it is a coincidence, and on 2026-10-05 it produced one a person could see -
   maxTokens sitting FLUSH against the save/verify strip. The cause was not a missing margin: #provform is a
   plain block inside a flex column, so the section's gap never reached the fields inside it, and each label
   and control stacked with no space at all.

   FIVE STEPS, chosen from THIS SHEET rather than from a framework (the counts are the spacing declarations
   in this file and web_panel_css.ts, comments stripped, taken 2026-10-05): 0 is not a step, and the mass
   lands on 8px (28), 6px (28), 10px (21), 4px (15), 2px (11). So:

     --sp-1  4px   the hairline: a chip's inset, the gap inside one row
     --sp-2  8px   the default: what a gap, an inner padding or a small margin usually is
     --sp-3 12px   a control's own room, and the space around a door in the sidebar
     --sp-4 16px   the space between two FIELD ROWS, and a component's own padding
     --sp-5 24px   between two things that are not one thing: two sections, the page's own edges

   --sp-1 IS 4px AND NOT 2px: a 2px step would round away 47 declarations and buy a rhythm nobody can see.
   A value that deliberately does not land on the scale says so with 'sp-keep' and the reason - a 264px
   column offset, the log's 96px composer room, the negative margin that undoes a row's own padding - and
   web_test.ts fails on any OTHER bare number, the same way it fails on a fourth font size. */
/* **TWO GAPS, AND THE ONE BETWEEN BLOCKS IS A RATIO** (the owner, 2026-11-28: "the blocks sit against each
   other"). --gap-row is the step a row spends on each side of its content, and it IS --sp-3, the scale's own step,
   so no new number is invented. --gap-block is 2.5 x it - 30px - and it is the air BETWEEN two blocks on the
   settings page: spacing expresses grouping, so a boundary a person can see has to be bigger than the gap between
   two rows, and a block gap that measures a row's gap measures nothing. The two names live beside the scale they
   are made of, and both sheets spend the names rather than a number typed where it is used. */
:root { --sp-1:4px; --sp-2:8px; --sp-3:12px; --sp-4:16px; --sp-5:24px;
  --gap-row:var(--sp-3); --gap-block:calc(2.5 * var(--gap-row)) }

/* **THE THREE PRIMITIVES**, in the one sheet every page already interpolates, so a field row on the settings
   page, a door in the sidebar and a button in a dialog are the SAME shape rather than three that agree by
   luck. They are shapes and not a framework: what was missing is a scale plus these, and a framework would
   be a second build step, a vendored file, and an abstraction to argue with about a page this size.

   A FIELD ROW is a label and its control, in ONE vertical rhythm: the pair is a column with --sp-1 between
   the label and the box, and the row BELOW it is --sp-4 away because the COLUMN that holds rows says so.
   That is the whole bug in the screenshot: a field with no row, and a row with no column. */
.fieldrow { display:flex; flex-direction:column; gap:var(--sp-1); min-width:0 }
/* THE COLUMN THAT HOLDS THEM: rows one --sp-4 apart, which is also the space above an action row. Anything
   in the column that is not a field row - a message, a warning, the buttons - is spaced by the same rule
   rather than by a margin one of them happens to carry. */
.fieldcol { display:flex; flex-direction:column; gap:var(--sp-4) }
/* AN ACTION ROW: the verbs under a form or a list row. THE SPACE ABOVE IT IS PART OF THE PRIMITIVE, which
   is the one thing a submit row must never lose - it is the space that was missing in the screenshot. */
.actrow { display:flex; gap:var(--sp-2); justify-content:flex-end; margin-top:var(--sp-4) }
/* AN ACTION ROW IN A COLUMN IS SPACED BY THE COLUMN: the margin above is for a strip that is NOT in one, and
   stacking both would put 32px above the buttons where the column already promises --sp-4. */
.fieldcol > .actrow { margin-top:0 }
/* A BUTTON: one class, its own vertical padding, and focus and disabled decided ONCE. A page keeps its own
   colours on top of it - what a page must not reinvent is the height, the radius, the cursor, and what a keyboard
   user or a disabled button sees. **AND THE SETTINGS PAGE TAKES THE BOX OFF EVERY ONE OF THEM BUT ITS FORM'S
   SUBMIT** (web_panel_css.ts, #settingspage .btn): on that page a box means "this submits the form you are looking
   at", and it has one. */
/* A CONTROL TAKES THE BODY'S SIZE (shared/type_scale.ts, the owner 2026-11-26): an input or a button left to the
   user agent's own font is the defect that file exists for, and this primitive is what a page's controls wear. */
.btn { font-family:inherit; font-size:var(--type-body); line-height:var(--lh-body);
  padding:var(--sp-1) var(--sp-3); border-radius:6px;
  cursor:pointer; background:var(--bg); color:var(--dim2); border:1px solid var(--line) }
.btn:hover { color:var(--fg); border-color:var(--line-hover) }
.btn:focus-visible { outline:1px solid var(--line-hover); outline-offset:1px }
.btn:disabled { opacity:.5; cursor:not-allowed }

/* **THE SHELL IS THREE ROWS AND THE DOCUMENT NEVER SCROLLS** (card t20261028-043441-1e6c: the composer
   jumps while a long response streams).

   THE OLD SHAPE, and it is measured rather than suspected (test/browser-test/composer_jump_rig.ts, the real
   page bytes in headless Chrome at 390x844, a synthetic stream): the transcript WAS the document. #top and
   #bar were the only two boxes out of flow, both position:fixed, and the page followed the growing document
   to its end -- scrollY 0 -> 1040 while the log's own scrollTop stayed 0 through every step. iOS Safari
   collapses and expands its toolbars as a DOCUMENT scrolls, which changes the layout viewport's height
   under a box fixed to its bottom: on an 844 -> 700 toolbar change the band between the transcript's last
   line and the composer's top went +24 -> -192 (216px of the reply slid under the composer and came back),
   and 144px is over the 100px keysAreUp() reads as a keyboard, so the bottom-follow STOOD DOWN for as long
   as the toolbar was expanded.

   THE SHAPE NOW: html is exactly the LAYOUT viewport, and it says so as a PERCENTAGE of the initial
   containing block rather than as a viewport unit (it was 100dvh until 2026-11-07). The body is a grid of
   three rows -- the top row, the transcript, the composer -- and every one of the three is IN FLOW. There is
   nothing left to scroll but the transcript, so nothing can move the composer: it is the shell's last row,
   and the shell's height is the box the browser lays the document into.

   WHY NOT A VIEWPORT UNIT (Xiaohu, 2026-11-07: the keyboard closes and the composer does not come back
   down -- the page keeps the keyboard's geometry and only a RELOAD puts it right). A DVH IS A VALUE THE
   BROWSER COMPUTES and re-evaluates when its own chrome moves, and NOTHING IN THE PAGE READS IT: so nothing
   here can notice it standing at a keyboard-up height, and the composer then sits at the bottom of a shell
   the keyboard's own height too short, with that height of blank under it. 100% is not a second value to
   keep in step with the viewport -- it is the box the document is laid out in, and a browser that has that
   box wrong has every page wrong. The toolbar case the unit was chosen for is the ICB's own height anyway
   (iOS's toolbars resize the layout viewport), so a percentage follows the toolbar exactly as the unit did.

   WHY THE DOCUMENT MUST NOT SCROLL AT ALL, rather than scroll invisibly: the toolbar transition is
   TRIGGERED by the document's own scrolling, so a shell that scrolls a document by one pixel buys the
   toolbar that comes with it. With the body overflow:hidden there is nothing for the browser to collapse
   against, and the only scroll container in the document is #log.

   AND THIS IS THE ONE DOCUMENT THAT IS A SHELL. The pairing door (loombot/auth.ts) builds its own sheet and
   is not this page. Every other box is out of flow and takes no row: the fixed #panel, #app and #scrim, and
   the two popups (#appmenu, .viewscrim). */
html { height:100%; overflow:hidden; overscroll-behavior:none }
body { margin:0; font-size:var(--fs-body); line-height:1.5; font-family:ui-monospace,SFMono-Regular,Menlo,monospace;
  background:var(--bg); color:var(--fg);
  height:100%; overflow:hidden; overscroll-behavior:none;
  display:grid; grid-template-rows:auto 1fr auto }
/* THE ROWS ARE NAMED IN EACH ELEMENT'S OWN RULE AND NOT HERE, one selector each: a rule of this file is
   found by ID in tests/web_test.ts, and a second rule for the top row would be the one a reader (and a
   test) saw first. Three rows: the top row, the transcript, the composer -- and #welcome SHARES the transcript's row,
   because it is the PICKER's greeting and #log is empty whenever it shows, so the two never both ask for
   room. Both items of that row may SHRINK (min-height:0), which has to be said in this file and not left
   to the default: a grid item's min-height:auto refuses to go below its content, and the row would
   then push the composer off the bottom of the shell instead of scrolling inside it. */
/* FULL-BLEED items, centred content. The log used to BE the 900px column, which meant a background on a
   turn stopped at the column edge; Xiaohu asked for the user's turn to be banded across the window. So the
   log is full width, '.item' is the band, and '.inner' is the column every item shares with the input row
   below it -- and both read the one --lane in theme.ts, so they cannot drift apart. */
/* THE 96px OF ROOM UNDER THE LAST LINE IS GONE (card t20261028-043441-1e6c, measured): it was the space a
   FIXED composer took at the bottom of the document, and the composer is a row of the shell now, so the end
   of a reply is followed to the log's own bottom edge and there is nothing to reserve for. The padding is
   the rhythm at both ends, which is what the transcript wants at its top too.
   THE LOG IS THE SCROLL CONTAINER, and that is what makes every reading in client/panel.js mean what it
   says (readerY, readerViewport, readerHeight, readerScrollTo): they are #log's scrollTop, clientHeight,
   scrollHeight and scrollTop again, and the window's are not read at all. overscroll-behavior:contain
   keeps the transcript's own rubber-band from chaining to the document, which is the shell's one rule. */
#log { padding:var(--sp-4) 0; margin:0; overflow-y:auto; overscroll-behavior:contain;
  grid-row:2; grid-column:1; min-width:0; min-height:0 }
.item { margin:0; padding:var(--sp-2) 0; white-space:pre-wrap; overflow-wrap:anywhere }
.inner { max-width:var(--lane); margin:0 auto; padding:0 var(--sp-4) }
/* The CLI's convention exactly ('cli/mod.ts'): '» ' for you, NOTHING for loom — an unprefixed reply is the
   common case and a label on every one of them is noise. The band and the marker are BOTH kept for the
   reason recorded there: a background alone inherits the theme's foreground, and the marker survives a
   paste, a monochrome screen and a colourblind reader where colour does not. */
.you { background:var(--you-bg); color:var(--you) }
/* The third one that can be in the transcript (see .machine .meta): a colour per lane, because the
   ink being dimmed is the lane's own. A block nested inside -- a code fence's background -- keeps its
   own colour now instead of being faded with the text; the state is transient and the text is what
   carries it. */
.item.queued .inner { color:color-mix(in srgb, var(--fg) 70%, var(--bg)) }
.item.you.queued .inner { color:color-mix(in srgb, var(--you) 70%, var(--you-bg)) }
/* On the first CHILD, not on .inner. Prose is now a block (.para), so a marker on the wrapper landed on its
   own line above the text instead of in front of it. ':first-child' covers a table or a code block opening
   the turn too. */
.you .inner > :first-child::before { content:"» "; color:var(--you-tag) }
/* HANGING INDENT, so a wrapped or multi-line question lines up under its own first character rather than
   under the marker. The CLI does the same by indenting continuation lines two spaces
   ('item.text.split("\n").join("\n  ")' in cli/mod.ts); in a browser it is one rule and it also covers
   soft-wrapped lines, which the terminal version cannot. */
.you .inner { padding-left:calc(16px + 1.2em); text-indent:-1.2em }
.machine { color:var(--dim); font-size:var(--fs-meta) }
/* Inside the column, for the same reason as the marker above: on the band it rendered at the window edge,
   detached from the text it belongs to. */
.machine .inner > :first-child::before { content:"···  " }
.notice { color:var(--notice) }
/* A HARNESS notice — a provider error, an interrupt, a quarantine — as against the page's own greeting,
   which is the other thing in this lane. Marked and ruled, because the whole bug this answers was a page
   that looked fine while every turn was refused: it must not read as one more dim machinery line, and it
   must not read as the agent talking either. The rule is on the first CHILD, like the other two lanes'
   markers, so a multi-line notice hangs under its own first character.

   AND IT IS META, NOT A MESSAGE. A notice is a card BESIDE the turn it is about, so it is drawn at the
   size this sheet already names for the machine lane and for notices (THREE SIZES, above) instead of the
   BODY size the reply above it is read at. Xiaohu, 2026-10-19, reported one interrupt sentence shown twice
   — in full here and TRUNCATED in the status row — and asked for this half small. Scoped to .harness: the
   page's own greeting is in this lane too and is not machinery. The stamp under it (.noticewhen) is this
   size as well and is told apart by its own colour. */
.notice.harness .inner { border-left:2px solid var(--notice); padding-left:var(--sp-3); font-size:var(--fs-meta) }
.notice.harness .inner > :first-child::before { content:"loom  " ; font-weight:600 }
/* WHEN it happened, small and under it: a notice whose time is unknown is a notice you cannot tell from
   one from last week, which is what made a restart lose the story even where the text survived. */
.notice .noticewhen { font-size:var(--fs-meta); color:color-mix(in srgb, var(--notice) 75%, var(--bg)) }
img { max-width:100%; border:1px solid var(--img-line); border-radius:4px; display:block; margin:var(--sp-2) 0 }
/* A tool-result image in the machine lane FOLDS to a thumbnail and expands on click; a reply's picture
   (img.shown, in the agent's lane) is full size. Size says who a picture is for. */
/* A result's METADATA: smaller and fainter than the machinery it describes, so it reads as data about the
   step and never as part of the value. */
/* DIMMED BY COLOUR, NOT BY OPACITY (2026-10-11, reported from a phone: a result's meta line floated
   across the top row as the transcript scrolled under it, while ordinary text was covered). An opacity
   below 1 makes a STACKING CONTEXT, and this page decides paint order by DOCUMENT ORDER with no z-index
   anywhere (tests/web_test.ts asserts the zero): #top is fixed and FIRST in the body, so an opacity box
   later in the tree paints OVER it. color-mix is not a stacking context, and on text over the page's
   own --bg it is the same pixels -- 70% of an ink over an opaque background IS what opacity .7
   composited to. .notice .noticewhen and .item.queued .inner are the other two in the transcript. */
.machine .meta { font-size:var(--fs-meta); color:color-mix(in srgb, var(--dim) 70%, var(--bg)); font-style:italic }
.machine img.thumb { max-width:160px; max-height:120px; cursor:zoom-in }
.machine img.thumb.open { max-width:100%; max-height:none; cursor:zoom-out }
/* IN FLOW, THE SHELL'S THIRD ROW (card t20261028-043441-1e6c). It was position:fixed; bottom:0; left:0;
   right:0 -- a box pinned to the LAYOUT viewport's bottom, which is why every browser-toolbar transition
   moved the composer, and why the log had to reserve its height as a band (panel.js writeBand) that the
   streaming follow rewrote on every frame. A row cannot overlap the transcript and cannot be moved by
   anything but the shell's own height, so the band is not a number any more.
   THE COLUMN AND THE APP SPLIT ARE MARGINS NOW: a static box has no left/right to be inset by, so the 248px
   of workspace column is #bar's margin-left (below) and the app panel's width is its margin-right (beside
   #app's own rule). */
#bar { background:var(--panel); border-top:1px solid var(--line); padding:var(--sp-3); grid-row:3 }
#row { max-width:var(--lane); margin:0 auto; display:flex; gap:var(--sp-2); align-items:flex-end }
/* THE FORM AROUND THE COMPOSER is the autofill suppression (web_page_html.ts, second rung, 2026-10-24), and it
   took the textarea's seat in the flex row above: a form is a flex item like any other, it shrink-wrapped, and
   the composer went to half width on the phone (Xiaohu, same hour). The seat is the form's now - grow and
   min-width:0 so the box inside is allowed to shrink - and #in's own flex:1 works again, because this is a
   flex row too. */
#composerform { flex:1; min-width:0; display:flex }
#chips { max-width:var(--lane); margin:0 auto var(--sp-2); display:flex; flex-wrap:wrap; gap:var(--sp-2) }
#chips[hidden], #composermsg[hidden] { display:none }
.chip { display:inline-flex; align-items:center; gap:var(--sp-2); border:1px solid var(--line); border-radius:6px;
  padding:var(--sp-1) var(--sp-1) var(--sp-1) var(--sp-1); background:var(--bg); font-size:var(--fs-meta); color:var(--dim2); max-width:220px }
.chip img { width:48px; height:48px; object-fit:cover; border-radius:4px; display:block }
.chip.gone img { display:none }
.chip.gone .chipname { text-decoration:line-through }
.chipkind { font-weight:600; padding:0 var(--sp-1) }
.chipname { overflow:hidden; text-overflow:ellipsis; white-space:nowrap }
.chipx { background:none; border:0; color:var(--dim2); cursor:pointer; font-size:var(--fs-ui); padding:0 var(--sp-1) }
/* The reason a message or a start was refused, printed above the box that refused it. ONE line for every
   refusal on every page: / is the same document as a session (2026-10-22), so there is no second one. */
#composermsg { max-width:var(--lane); margin:0 auto var(--sp-2); font-size:var(--fs-meta); color:var(--busy) }
/* A TEXTAREA, not an input: a long message must wrap rather than scroll sideways, which is unreadable and
   hides the start of what you typed. 'resize:none' because the height is driven by content (see autoGrow);
   'max-height' stops a pasted essay from covering the conversation, and it scrolls past that. */
/* box-sizing:border-box is LOAD-BEARING, not tidiness. autoGrow sets height to scrollHeight, and a
   textarea's scrollHeight INCLUDES its padding — so under the default content-box that padding is counted
   twice: once inside the measurement and again outside the height. Measured at 8px padding and a 21px line
   height, a one-line message got a 37px content area for 21px of text, and the 16px surplus read as a
   permanent empty line at the end of the box. Reported by Xiaohu 2026-09-21. */
#in { flex:1; box-sizing:border-box; background:var(--bg); color:var(--fg); border:1px solid var(--line);
      border-radius:4px; padding:var(--sp-2); font:inherit; resize:none; overflow-y:auto; max-height:40vh;
      line-height:1.5; white-space:pre-wrap; overflow-wrap:break-word }
/* Code blocks. 'white-space:pre' (not pre-wrap) so code keeps its columns, with a scrollbar when it must —
   wrapping code changes what it means. The '.item' around it is pre-wrap, hence the explicit reset. */
pre.code { margin:var(--sp-2) 0; padding:var(--sp-3) var(--sp-3); background:var(--panel); border:1px solid var(--line);
           border-radius:4px; overflow-x:auto; white-space:pre; font:inherit }
pre.code code { white-space:pre }
code.inline { background:var(--panel); border:1px solid var(--line); border-radius:3px; padding:0 var(--sp-1) }
/* Markdown blocks. The page font is monospace throughout and stays that way — these size and space the
   constructs without switching typeface, so a table still lines up with the code blocks above it. */
.para { margin:0 0 var(--sp-3) }
.para:last-child { margin-bottom:0 }
h1.md, h2.md, h3.md, h4.md, h5.md, h6.md { margin:var(--sp-3) 0 var(--sp-2); font-weight:600; line-height:1.3 }
h1.md { font-size:1.35em }
h2.md { font-size:1.2em }
h3.md { font-size:1.08em }
h4.md, h5.md, h6.md { font-size:1em; color:var(--head) }
/* A REAL table, which is the whole reason this is easier in a browser than in the terminal: alignment comes
   from the delimiter row via text-align, and wrapping and reflow are the browser's problem.
 *
 * A WIDE TABLE WRAPS INTO THE COLUMN, AND A NARROW ONE SCROLLS AT 768 -- Xiaohu's design, 2026-10-01, after
 * two of mine got one half each:
 *
 *   v1 (as reported)     on a phone, a table too wide for the screen wrapped every cell onto three lines,
 *                        with no way to reach the rest;
 *   v2 (the first fix)   the wrapper took the scrollbar and the table was sized to its CONTENT -- which
 *                        fixed the phone and made every table as wide as its longest cell at EVERY width:
 *                        1464px inside a 936px column with 528px of it behind a scrollbar, nothing
 *                        wrapping anywhere;
 *   v3 (mine)            a 768px cap plus a 480px floor: it wrapped on a big screen, but it also CAPPED the
 *                        big screen at 768 (an 1136px column wasting 368px of itself) and made a narrow
 *                        table on a phone scroll 90px for nothing;
 *   v4 (this)            THE CAP IS THE COLUMN OR 768px, WHICHEVER IS LARGER -- max(100%, 768px). A wide
 *                        column gets a table as wide as the column, wrapping inside it; a narrower one gets
 *                        a table that HOLDS 768 and scrolls, rather than five columns squeezed into 63px.
 *
 * THE SCROLL CONTAINER IS THE WRAPPER, not the table, and that is not a style preference either: with
 * overflow-x:auto on the table itself, display:block makes the rows an ANONYMOUS table box sized to the
 * BLOCK's width, so the columns are compressed to fit and the scrollbar never appears. The cap is on the
 * TABLE because a cap is what makes a cell wrap; the WRAPPER keeps the scrollbar, because a table cannot
 * scroll itself.
 *
 * Measured in Chrome on five columns of prose whose longest cell wants 1464px:
 *   a 1136px column (a 1400px window)    the table 1136px, first column 130px, nothing to scroll
 *   a  936px column (1200px)             the table 936px, nothing to scroll
 *   a  636px column (900px, panel open)  the table 768px, 132px to scroll
 *   a  600px column                      the table 768px, 168px to scroll
 *   a  390px column (a phone)            the table 768px, 378px to scroll, first column 92px on 3.4 lines
 * A NARROW table still fills the column at every width (min-width:100%), a phone included -- where v3's
 * floor made a two-column table scroll 90px for no reason at all.
 *
 * 768 IS A JUDGEMENT, not a derivation: the width below which a five-column table stops reading as a table.
 * And it is compared to the COLUMN, not the window -- an open app panel takes 248px of the window, so a
 * 900px window is a 636px column and scrolls 132px. That is this rule working, not an accident of it. */
/* THE WRAPPER'S OWN RULE IS NOT HERE, AND THAT IS THE FIX (2026-11-08, card t20261108-043648-5961):
   .tablewrap lives in shared/theme.ts, because that string is the sheet EVERY panel document has
   (servedPage interpolates it below, and an app page in the panel links it at /theme.css). While the rule
   was written here alone, the panel's rendered markdown -- the file viewer's .md, the board's card detail,
   both drawn by the shared renderer -- was a table with no container at all. It is one statement there and
   no second copy here: what stays in this file is the table's own GEOMETRY, whose 768px cap is a judgement
   about this sheet's 900px lane. */
table.md { border-collapse:collapse; width:max-content; min-width:100%; max-width:max(100%, 768px) }
table.md th, table.md td { border:1px solid var(--line); padding:var(--sp-1) var(--sp-2); text-align:left; vertical-align:top }
table.md th { background:var(--panel); font-weight:600 }
ul.md, ol.md { margin:var(--sp-2) 0; padding-left:var(--sp-5) }
ul.md li, ol.md li { margin:var(--sp-1) 0 }
blockquote { margin:var(--sp-3) 0; padding:var(--sp-1) 0 var(--sp-1) var(--sp-3); border-left:3px solid var(--line); color:var(--dim2) }
hr { border:0; border-top:1px solid var(--line); margin:var(--sp-3) 0 }
a { color:var(--you) }
a:hover { text-decoration:underline }
strong { font-weight:600 }
.lang { color:var(--dim2); font-size:var(--fs-meta); display:block; margin-bottom:var(--sp-2) }
.t-com { color:var(--dim) }
.t-str { color:var(--str) }
.t-kw  { color:var(--kw) }
.t-num { color:var(--num) }
.t-fn  { color:var(--fn) }
button { background:var(--line); color:var(--fg); border:0; border-radius:4px; padding:var(--sp-2) var(--sp-3); font:inherit; cursor:pointer }
/* .45, the number .rowacts > .act:disabled already uses, so the page has ONE disabled weight rather than two
   that differ by nothing anybody chose. cursor:default was already right here -- a disabled composer button has
   never shown a pointer. */
button:disabled { opacity:.45; cursor:default }
/* THE COMPOSER HAS NO BUTTON: Enter sends and Shift+Enter makes a line (inp.onkeydown, client/conversation.js), a
   send while the socket is not open is QUEUED rather than lost, and the STOP is in the workspace's own ⋯
   menu (2026-09-29). What a button block here would have to keep in mind: the rest state was generic and
   the four states were named by ID on purpose -- button:enabled:hover is (0,2,1), the exact weight of
   .rowacts > .act, and being later in this sheet it would win that tie and repaint the panel's action buttons.
   The button:disabled rule above stays: the panel's action buttons are still buttons. */
/* ABOVE the prompt, as the CLI has it — not beside it. Sharing the row cost a fixed 120px of width that a
   phone does not have, so the textarea was squeezed by a element that is usually empty. Reserving nothing is
   the point: ':empty' collapses it entirely, so a resting session gives the full width to the input and the
   line appears only when there is something to say. */
#statusrow { max-width:var(--lane); margin:0 auto var(--sp-2); color:var(--dim2); font-size:var(--fs-meta); line-height:1.4;
  display:flex; gap:var(--sp-1); align-items:baseline }
/* hidden has to be restated: an author display:flex outranks the user agent's [hidden] rule. And the row
   collapses when ALL THREE parts have nothing to say, so a resting session still gives the prompt its height. */
#agents[hidden] { display:none }
#statusrow:has(> #status:empty):has(> #agents[hidden]):has(> #ctx:empty) { display:none }
#status:empty, #ctx:empty { display:none }
/* THE DOT BETWEEN THE PARTS IS CSS, and each rule names a part BEFORE it, so a part that has nothing to say
   leaves no dangling separator - and a part with something to say gets exactly ONE dot however many parts
   stand in front of it, because every matching rule writes the same ::before. That is the whole reason they
   are three elements instead of one text node: the order is a decision (word, count, context) and this is
   what keeps it changeable. The general-sibling form is what makes that true of the LAST part: with the
   adjacent form alone, a hidden #agents would leave #ctx with no dot. */
#status:not(:empty) + #agents:not([hidden])::before,
#status:not(:empty) ~ #ctx:not(:empty)::before,
#agents:not([hidden]) ~ #ctx:not(:empty)::before { content:"·" }
/* THE AGENT COUNT AND ITS CARD. The dotted underline is the hint that there is more under it. The card is
   a child of the count, so :hover and :focus-within are one rule for the mouse and the keyboard; it opens
   UPWARD because the bar is pinned to the bottom of the window. Theme variables only, no new colours. */
#agents { position:relative; cursor:default; border-bottom:1px dotted var(--dim2) }
#agents:focus-visible { outline:1px solid var(--line-hover); outline-offset:1px }
#agentcard { display:none; position:absolute; bottom:calc(100% + 6px); left:0; background:var(--bg);
  color:var(--fg); border:1px solid var(--line); border-radius:6px; padding:var(--sp-2) var(--sp-3); white-space:nowrap;
  grid-template-columns:auto auto auto; column-gap:var(--sp-3); row-gap:var(--sp-1);
  /* BOUND TO THE WINDOW (reported from a phone, 2026-09-30). The card floats from the COUNT's left edge
     and grows right -- #agents sits mid-row, after the context reading -- so nothing about it is anchored
     to the screen, and with every line nowrap a wide one walked off the right edge. The bound is what a
     floating box needs to be safe at ANY width; the cells stay nowrap so the three columns keep their
     alignment, and the one row that is a SENTENCE is allowed to wrap instead (see .compaction). */
  max-width:calc(100vw - 24px) }
#agents:hover #agentcard, #agents:focus-within #agentcard { display:grid }
#agentcard .rate { text-align:right; font-variant-numeric:tabular-nums }
#agentcard .ended { color:var(--dim) }
/* PARKED BECAUSE THE LAST TURN FAILED — in the notice colour in both places that used to say 'idle' about
   it (the status row, and the root's row in the card). The notice colour and not the danger one: the agent
   is alive and one message away from carrying on, which is exactly what 'stopped' and 'failed' are not. */
#agentcard .stalled { color:var(--notice) }
#status.stalled { color:var(--notice) }
#agentcard .head { color:var(--dim2) }
#agentcard .compaction { grid-column:1 / -1; border-top:1px solid var(--line); margin-top:var(--sp-1); padding-top:var(--sp-1);
  color:var(--dim2); white-space:normal }
/* THE ROWS THE CARD DOES NOT DRAW (loombot/agent_stats.ts caps the ended ones, ENDED_AGENTS_SHOWN): one grey
   sentence for the rest of the run. It spans the grid like the compaction line and carries no rule of its
   own -- it belongs to the ended rows above it rather than opening a section after them. */
#agentcard .earlier { grid-column:1 / -1; color:var(--dim2); white-space:normal }
/* THE MODEL THIS CARD IS ABOUT (Xiaohu, 2026-10-11): one line per SESSION, because the choice is resolved
   per session, and a child that names no provider inherits its parent rather than the root; a line per row
   imply the rows could differ. Its own class rather than .earlier, whose name is about the rows the card
   does not draw; it spans the grid like that one and introduces nothing of its own. */
#agentcard .model { grid-column:1 / -1; color:var(--dim2); white-space:normal }
/* THE APP TABS: one per app registered with this workspace, above the transcript that produced them. An
   app is an MCP server that hands loombot its bytes, so a tab means a process is running behind it -- never
   a directory somebody made. Plain links,
   because that is what a tab is here — loom OFFERS an app and the person clicks it, so a tab that could not
   be middle-clicked into its own window would be a button pretending to be a link. The colours are the
   panel variables and the dot is the panel dot: an app with a live player must read the same as a workspace
   with a live agent, or the page has two vocabularies for "something is running". */
/* THE TOP ROW (the unified-panels feature, loom-hq/docs/tracking/features): the one bar on every screen. The workspace list
   control at its left end, the app tabs, then the two app controls at its right end. ALWAYS THERE on this
   page now -- the list control needs a home even when no app exists -- so --tabsh is a constant and the
   first app to register moves nothing. The three things that used to sit at the top -- the workspace
   column, the app panel and the transcript -- start below it through --tabsh.

   FIXED UNTIL 2026-10-28, AND IN FLOW NOW (card t20261028-043441-1e6c). It was fixed for a reason that has
   gone: the document was the scroll container and the page scrolled itself to the bottom on every frame, so
   a row in normal flow was far above the viewport (2026-09-23, reported as the tabs not existing on a
   135-turn conversation). The document does not scroll at all any more -- the shell is a grid and the
   transcript scrolls inside its own row -- so the row can be in flow, and being in flow is what stops it
   from being painted over anything.

   NOTHING MOVES A TAB WHILE YOU ARE NOT OPENING ONE. The strip (#tabs) is the growing middle of the row and
   the list control has a fixed box at its left end, so the row is stable. The two APP controls are not in
   the row AT ALL until an app is open (display:none, their rule below): they were visibility:hidden so that
   opening or closing an app could not shift the right-aligned tabs, and a phone paid 72px of empty bar for
   that — space given to two controls that could do nothing with no app to act on (reported 2026-09-29).
   Opening or closing an app now moves the tabs by the controls' width, once, on the action that did it;
   opening or closing the list, dragging the grip and a phone app full-screen touch no rule here.

   A FIXED HEIGHT and NO WRAP: a second row would change --tabsh and shift everything under it, so an
   overflowing strip scrolls sideways instead. Right-aligned by an AUTO MARGIN on the first tab rather than
   justify-content:flex-end, because an auto margin collapses to 0 when the tabs overflow -- the strip then
   scrolls from its left end -- where flex-end would push the first tabs off the left edge, out of reach of
   the scroll. Registration order, left to right.

   No z-index (there is none on this page): nothing is painted over the row. The four boxes that start BELOW
   it -- #panel, #app, #scrim and .viewscrim -- are still rooted at --tabsh, and the row IS --tabsh tall, so
   the constant and the row cannot disagree.
   THE PADDING UNDER IT IS GONE (card t20261028-043441-1e6c): body's padding-top:var(--tabsh) was the room a
   fixed row needed under itself, and the row is the shell's own first row now. */
body { --tabsh:42px }
/* THE ROW'S OWN SIZE, so every control it carries inherits one number: they were 12px beside a 16px name. */
#top { height:var(--tabsh, 0px); box-sizing:border-box; font-size:var(--fs-ui); grid-row:1;
  display:flex; flex-wrap:nowrap; align-items:center; gap:var(--sp-2); padding:0 var(--sp-2);
  background:var(--bg); border-bottom:1px solid var(--line) }
/* THE STRIP GIVES UP ITS WIDTH SO THE CONTROLS NEVER HAVE TO -- the other half of the phone report of
   2026-09-30 (a 34-character filename in a tab, a where-line down to "lo…", the app's two controls pushed
   off the row). min-width:0 is the load-bearing half: a flex item will not shrink below its content's width
   without it, so the row grows wider than the viewport and whatever is last -- #appclose -- leaves the
   screen. With it, the strip shrinks to nothing, and overflow-x:auto turns the tab that does not fit into a
   horizontal scroll INSIDE the strip -- which is what a long name in a tab should cost: a scroll, not a
   control. */
/* **THE ACTION SLOT AT THE ROW'S END** (the owner, 2026-11-25): ONE position, and the view decides what is in it -
   the app's control on the session view, close on the settings page. THE SLOT IS WHAT CARRIES margin-left:auto
   (it took it from #appmenubtn, which no longer owns the row's right edge): the row's end is one place on every
   screen, and a second flexible thing between #menu and it would make the two views disagree about where it is.
   THE SWITCH IS ONE ATTRIBUTE ON THE BODY, written by client/panel.js settingsShow - not a second bar, not a
   lookalike: the markup above and these rules are the only bar in the product.
   THE ORDER OF THE FOUR RULES IS THE MECHANISM at equal specificity: shown pair first, then the two that say what
   the settings view puts there, so data-view="settings" wins over data-apps="some" by document order. */
#topaction { margin-left:auto; flex:none; display:flex; align-items:center; gap:var(--sp-1) }
/* Both it and its menu appear only when there is an app to name (data-apps, set by drawTabs). */
#appmenubtn { display:none }
body[data-apps="some"] #appmenubtn { display:flex }
/* AND THE SETTINGS PAGE'S ACTION EXISTS ONLY WHILE THAT PAGE IS UP. Close is the way out of the page, so it is the
   page's action and not the app's; it is the same .topbtn box, wider because it is a word. */
#settingsclose { width:auto; padding:0 var(--sp-2); display:none; font-size:var(--fs-ui) }
body[data-view="settings"] #appmenubtn { display:none }
body[data-view="settings"] #settingsclose { display:flex }
/* THE BUTTON IS AS WIDE AS ITS LABEL, unlike the square .topbtn icons, and the label is capped so a long app
   title cannot push the row wider than the viewport — the failure the per-app strip had. */
#appmenubtn { width:auto; gap:var(--sp-1); padding:0 var(--sp-2); max-width:46vw; font-size:var(--fs-ui); overflow:hidden }
#appmenulabel { overflow:hidden; text-overflow:ellipsis; white-space:nowrap }
/* The caret inherits the button's own size: it was its own 10px, a fourth size in a one-character glyph. */
#appmenucaret { flex:none; color:var(--dim) }
/* OPEN, and the button says so to a screen reader too (aria-expanded, set by the page script). */
#appmenubtn[aria-expanded="true"] { color:var(--fg); border-color:var(--line-hover) }
/* THE MENU hangs under the button at the row's right edge, so it opens INWARD and cannot leave the screen on
/* THE MENU hangs under the button at the row's right edge, so it opens INWARD and cannot leave the screen on
   a narrow one. max-height with overflow-y means many apps scroll the menu rather than growing past the
   viewport. */
/* THE CARD IS THE THEME'S NOW (card t20261021-063446-f637): #appmenu names shared/theme.ts's
   .loom-menu-panel — the same panel, the same rows and the same separator the app pages' header menu and the
   agent menu on a workspace row wear. One border, one background, one row in the product, rather than three
   that agreed by luck. What is left here is what is THIS menu's alone: POSITION:FIXED, placed by the script
   (placeAppMenu), because this element sits at the end of the body — after #app — so that document order
   alone paints it above the app panel, with NO z-index anywhere on this page; out there it has no positioned
   ancestor to be absolute against. Its width is the theme's 9rem now rather than 180px of its own, and the
   maximum is here so a long app title cannot push a phone sideways. */
#appmenu { position:fixed; max-width:80vw; max-height:min(60vh, 420px); overflow-y:auto; box-sizing:border-box }
#appmenu[hidden] { display:none }
/* THE APPS, one per row and full width — a menu, not a strip, so nothing scrolls sideways and a long title
   wraps its box instead of pushing a control off the row. NO GAP: the theme's rows carry their own padding,
   which is what makes this menu and the other two space their items by the same number. */
#tabs { display:flex; flex-direction:column; min-width:0 }
/* THE RULE between switching and doing is the theme's .loom-menu-sep, named in the markup. Hidden with the
   item it separates: with no app on screen there is nothing below it to separate from. */
/* THE ONE ACTION, and it exists only while an app is on screen — Hide acts on THAT app, and with none there
   is nothing for it to do. Hidden by DISPLAY, so it leaves the Tab order and the accessibility tree, which
   is what "not there" has to mean: an invisible box still takes room, and on a phone that was 72px of empty
   bar at the right end, for controls that could do nothing (reported 2026-09-29). display:flex and not
   block, because the shown rule restates the SHOWN value and not merely a visible one. */
#appmenusep, #appclose { display:none }
body[data-app="on"] #appmenusep { display:block }
body[data-app="on"] #appclose { display:flex }
/* AND NO .appitem ANY MORE: that class WAS the row face here (its own border, its own radius, its own
   padding), and a row is the THEME's now -- matched by the panel's own button and link rule. The class is
   deleted from the markup rather than left naming nothing. */
/* THE ROW'S ICON BUTTONS: the list (#menu) and the app menu's control (#appmenubtn). One box for both, so
   the row reads as one control vocabulary; position:relative is what #menubadge sits against. */
.topbtn { flex:none; position:relative; box-sizing:border-box; width:30px; height:30px; padding:0; display:flex;
  align-items:center; justify-content:center; font:inherit; font-size:var(--fs-body); line-height:1; background:none;
  color:var(--dim2); border:1px solid transparent; border-radius:6px; text-decoration:none; cursor:pointer }
.topbtn:hover { color:var(--fg); border-color:var(--line-hover); text-decoration:none }
/* THE RING IS THE PROOF, not decoration: a control you can reach with Tab and see where you are is what
   makes these real buttons, so no rule on this page may style a focus ring away. tests/web_test.ts
   asserts that over the whole sheet (outline:none, outline:0: zero of them) rather than trusting a comment. */
.topbtn:focus-visible { outline:1px solid var(--line-hover); outline-offset:1px }
/* THE ATTENTION BADGE on the list control: the panel dot colours (amber = a turn failed, red = failed or
   stopped), but placed on the icon's top-right corner and ringed in the page background, so it reads as a
   badge on a control and not as the "•" some app titles use as a separator. [hidden] restated: .dot sets
   display, which outranks the user agent's [hidden] rule. */
#menubadge { position:absolute; top:3px; right:2px; width:8px; height:8px; margin:0; box-shadow:0 0 0 2px var(--bg) }
#menubadge[hidden] { display:none }
/* THE BRAND, beside the list control: the product's name, at the LEFT end, where the row's identity belongs
   (Xiaohu, 2026-10-02). Dim, and NOT a link: it goes nowhere on this page, and a control that does nothing
   costs a tab stop and teaches a reader to try it — the list control and the apps menu are what this row is
   for. flex:none so the phone's where-line gives up its width to the brand and never the other way round,
   which is the rule the app strip already follows. */
#brand { flex:none; color:var(--dim); user-select:none }
/* THE loombot MARK IS THE LIST CONTROL, AND IT IS 'currentColor' RATHER THAN A COLOUR OF ITS OWN (Xiaohu,
   2026-10-10). The file is drawn in 'currentColor', and the one piece of dress taken off it is the
   '--loombot-icon-fg' fallback that would otherwise freeze the ink at #141414 - so the mark IS the colour of
   the control it sits in, and it follows the row through a theme change, a hover and the focus ring exactly
   as the ☰ glyph it replaced did. 'brand_icon.ts' argues the attribute; the light/dark pair of the row in
   the evidence is what shows it.

   SIXTEEN PIXELS in a THIRTY PIXEL box, and the width/height attributes ON THE SVG are overridden here on
   purpose: the file is ONE drawing at a 128-unit viewBox serving a 16px tab, a 30px control and a bookmark
   bar, so the size belongs to the place it is put and not to the file.

   NO STROKE-WIDTH OVERRIDE, and that is a decision rather than an omission: the drawing's own 10 and 14 units
   ARE the small-size tuning, and at 16px they are 1.25px and 1.75px - the thread lighter than the caret,
   which is the drawing's intent. Sixteen rather than eighteen because the badge is a real 8px box at the
   control's top-right (top:3px right:2px) and the caret's upper arm reaches x=13.25 of 16: at eighteen the
   two would touch, and the badge's 2px background ring would take a bite out of the caret instead.

   THE MARK IS CENTRED BY .topbtn (display:flex) like every other control in the row, so no rule here has to
   place it, and it is NOT sized BY ITS FONT: the glyph was text and this is not, which is why the box is
   what has to be the same and not the font. */
#menu svg { display:block; width:16px; height:16px; flex:none }
/* WHERE YOU ARE, phone only (the desktop has the list for that): the current SESSION's status dot, in the
   class its own row in the list wears. What it does NOT carry any more is the NAME (Xiaohu, 2026-10-02): the
   phone hides #wherename and shows the dot alone, because the brand sits in that space now and the name is
   one press away in the list -- see the phone query at the foot of this file for the whole argument. */
#where { display:none }
/* THE APP PANEL: the session split left and right, chat one side and the app the other (Xiaohu,
   2026-09-23), so an app is used BESIDE the conversation instead of in another browser tab.

   --appw is the split, in px and not a percentage, because #log has to reserve exactly the same width and
   a percentage padding on #log resolves against #log OWN width -- two different numbers that would drift
   apart. Set on <body> by the grip, so one custom property moves all three rules together.

   AND IT IS CLAMPED, in CSS, which is the whole point (2026-10-15, Xiaohu: shrinking the window from a large
   screen to a small one made the conversation vanish -- the panel kept the px width it was given, covered the
   window, and #log's matching reservation crushed the chat to one character per line; closing and reopening
   the app did nothing, because the stored width was simply applied again). --appw stays what the person
   chose, so going back to a wide screen restores it; --appw-eff is what the layout may spend, and it can
   never take more than 75% of the viewport. A resize handler would have to run on every path that restores
   state -- opening the app, restoring a session, a window drag -- and would still be wrong for one of them.
   This cannot be forgotten by a caller. Below 720px the split is dropped entirely by the phone query below. */
body { --appw: 420px }
body { --appw-eff: min(var(--appw), 75vw) }
#app { display:none; position:fixed; top:var(--tabsh, 0px); right:0; bottom:0; width:var(--appw-eff);
  background:var(--bg); border-left:1px solid var(--line); flex-direction:column }
body[data-app="on"] #app { display:flex }
/* THE FRAME POOL'S CONTAINER takes the slot the one iframe had, and every frame fills it. Exactly one
   frame of the six is displayed at a time -- openApp swaps the hidden attribute -- and a hidden frame is
   NOT display:none by accident: it is what makes a background app's document report itself hidden and
   stop asking, and the shown frame the one reporting visibility. */
#appframes { flex:1 1 auto; width:100%; display:flex; flex-direction:column; min-height:0 }
#appframes > iframe { flex:1 1 auto; width:100%; border:0; background:var(--bg) }
#appframes > iframe[hidden] { display:none }
/* THE GRIP is the divider you drag. 8px and sitting half outside the panel, because a 1px border cannot be
   hit with a mouse and certainly not with a finger. */
#appgrip { position:absolute; left:-4px; top:0; bottom:0; width:8px; cursor:col-resize }
body[data-app="on"] #log { padding-right:calc(var(--appw-eff) + 16px) }
body[data-app="on"] #bar { margin-right:var(--appw-eff) }
@media (max-width: 720px) {
  /* A PHONE CANNOT SPLIT -- 420px beside a conversation leaves neither side readable -- so the app takes
     the whole width and the conversation FOLDS AWAY behind it. #bar goes too: a send box under a
     full-screen app belongs to a conversation you cannot see. The top row stays above it, so the way back
     (#appclose, which HIDES the panel -- the app keeps running) is always in view: one tap each way. */
  #app { left:0; width:auto }
  #appgrip { display:none }
  body[data-app="on"] #log { display:none; padding-right:0 }
  body[data-app="on"] #bar { display:none }
}
/* A TAB IS A ROW OF THE THEME'S MENU NOW (card t20261021-063446-f637), not a chip of its own: the row's
   face, its padding, its hover and the marker for the tab on screen all come from shared/theme.ts's
   .loom-menu-panel, which is what makes this menu and the agent menu and an app's own header menu look like
   one product. What is left here is the two facts that are a TAB's rather than a row's: its title is written
   by an app and may be long, so it WRAPS (the theme's rows are nowrap), and a channel that is down is read
   as a colour. "You are looking at this one" is the theme's [aria-current="true"] -- markTabs sets the
   attribute, and the class it used to set as well ("here") was deleted with the rule that read it. */
.tab { position:relative; white-space:normal }
/* The name may be long; it wraps inside the menu instead of widening the row. */
.tab > :first-child { min-width:0; overflow-wrap:anywhere }
/* A tab whose CHANNEL IS DOWN does not look normal. The COLOUR says it now -- the status words that used
   to say it went on 2026-10-20 (client/conversation.js) -- and it is the same orange as the dot beside the
   label, so one broken connection is one signal instead of a border and a dot that disagree. It was
   --danger-fg, which is this page's word for "failed": an app whose socket has gone has not failed, it is
   unreachable, and it comes back on its own when a page dials in again. */
.tab.gone { color:var(--notice) }
   unreachable, and it comes back on its own when a page dials in again. */
.tab.gone { border-color:var(--notice); color:var(--notice) }
/* THE TWO STATES A TAB'S DOT HAS, and they are the CHANNEL's: up while the app has a socket to loombot, down
   when it has not. Whether anyone is LOOKING is not a third state and is not drawn at all (Xiaohu,
   2026-10-20) -- the fact stays in the payload, where the redial and the app's own last-page call read it.
   Named here rather than in the panel's dot vocabulary on purpose: .dot.idle, .dot.stopped and .dot.closed
   are the workspace rows' words for an AGENT, and a tab is not one. */
.dot.up { background:var(--ok) }
.dot.down { background:var(--notice) }
${PANEL_CSS}
/* The log and the input bar make room for the panel rather than sitting under it: the panel is a fixed
   column and out of flow, so nothing in the grid pushes them.
   THE BAR'S HALF OF THAT IS A MARGIN NOW (card t20261028-043441-1e6c): the shell's third row spans the
   window, and a static box gives up the same 248px on its left instead of being positioned from it. */
/* sp-keep: 264px is the column the panel occupies (248 + the 16px gap), not a rhythm. */
#log { padding-left:264px }
#bar { margin-left:248px }
/* THE WELCOME'S COLUMN, and it is the transcript's on purpose: #welcome sits above #log and has to line up
   with what #log draws, so it reserves the same 264px (248 for the panel + the 16px gap) and puts its content
   in the same .inner lane every item and the composer's #row use. THE PAGE RULES AROUND IT (main, #home) were
   the deleted home page's and are noted where they are; this one is the greeting's, which came back
   2026-10-22 as part of the picker rather than as a page of its own.
   sp-keep: the 264px is that same panel-plus-gap column, the value #log reserves above, not a rhythm. */
#welcome { padding:var(--sp-4) 0 0 264px; grid-row:2; grid-column:1; min-height:0; overflow-y:auto }
/* **AN EMPTY TRANSCRIPT DOES NOT GET THE PRESSES** (measured in real Chrome at 390x844, 2026-11-24).
   #welcome and #log are BOTH grid-row 2 / grid-column 1, #log comes LATER in the document, and on the picker
   it is an empty box the size of the card — so it painted over the greeting and swallowed every press aimed
   at the sessions drawn in it: elementFromPoint at the middle of a welcome row answered the log, not the row,
   and the page looked dead rather than wrong.
   IT IS pointer-events AND NOT A z-index, and that is a MEASUREMENT: #welcome { position:relative;
   z-index:1 } fixed the press and BROKE the phone's drawer — the panel is position:fixed with no z-index of
   its own, so a card with one painted over the open list and its rows stopped taking presses (the same probe
   read atPoint "whead" where a sidebar row's centre should be). This rule cannot reorder anything: it only
   says that a log with nothing in it is not in the way, and the moment the first item is drawn the transcript
   takes its own presses back. */
#log:empty { pointer-events:none }
/* THE HOME PAGE'S COLUMN, and it is the transcript's number on purpose: 264px is 248 (the panel) + 16 (the
   gap), the value #log above reserves for the same column. Below 720px it is the phone's padding, in the
   media query with #log's.
   THE PAGE'S OWN RULES follow, and they are in this sheet for the reason the string is one: a page-local
   block is a second place --panel, --line and the type scale get decided, and tests/loombot_panel_test.ts
   pins that both pages ship this sheet byte for byte. */
/* sp-keep: the 264px is that same panel-plus-gap column, the value #log reserves above. */
main { padding:var(--sp-5) var(--sp-4) var(--sp-5) 264px }
/* THE HOME PAGE'S OWN BOTTOM ROOM: its input is the fixed #bar a session's composer uses (home_page.ts),
   so the last line of the page needs the space #log reserves for it above. */
/* sp-keep: the composer's room again, this page's half of what #log reserves. */
#home { padding-bottom:96px }
/* The heading over the start box: it labels a section of the page rather than the page, so it is set at the
   chrome size and uppercased rather than as an h1 — the greeting carries the page's h1 (.welcome below). */
main h2 { font-size:var(--fs-ui); letter-spacing:.06em; text-transform:uppercase; color:var(--head); margin:0 0 var(--sp-3) }
/* .act IS ALONE NOW: this block and the hover below it were SHARED with the folder picker's own button,
   and only that dead half was cut when the picker's rules went (2026-10-05, t20261005-045924-a7bd).
   The live half is unchanged, byte for byte. */
.act { font:inherit; font-size:var(--fs-ui); padding:var(--sp-2) var(--sp-3); border-radius:6px; cursor:pointer;
  background:var(--panel); color:var(--fg); border:1px solid var(--line) }
.act:hover { border-color:var(--line-hover) }
.err { color:var(--danger-fg); background:var(--danger-bg); padding:var(--sp-2) var(--sp-3); border-radius:6px }
/* THE GREETING, at the top of the page: it says what loom is, where the eye lands first. It was a centred
   hero with 56px of padding while it was the whole page. Left-aligned and sized like a paragraph now,
   because the page carries more than the greeting — on a phone the first screenful is the entire budget,
   and a hero would spend it on saying hello. */
.welcome { background:var(--panel); border:1px solid var(--line); border-radius:8px;
  padding:var(--sp-4) var(--sp-4); margin-bottom:var(--sp-5) }
/* SIZE NAMED, not dropped: an h1 with no rule is the browser's 2em, which measured 32px here -- the welcome
   heading is the body's own size and bold, which is the only emphasis it needs. */
.welcome h1 { font-size:var(--fs-body); text-transform:none; letter-spacing:0; color:var(--fg); margin:0 0 var(--sp-2) }
.welcome p { color:var(--dim); margin:0; max-width:62ch }
/* **THE SESSIONS THE PICKER OFFERS, UNDER THE GREETING** (card t20261123-213253-de24): a heading and the
   panel's OWN rows inside the card. Nothing about the rows is restyled -- .wsrow, .ws, .name, .st and .about
   are the panel's (web_panel_css.ts), so the two surfaces cannot drift into two row languages -- and what is
   added is the label over them and the room the card needs around them.
   THE LABEL IS A SECTION LABEL AND NOT A HEADING OF THE PAGE (the h1 above is that), so it is set the way the
   panel's own section label is: the chrome size, uppercased, --head. It says what a person would say out loud
   -- 'still open', 'recent' -- rather than naming a state. */
.welcome .whead { margin:var(--sp-4) 0 var(--sp-1); font-size:var(--fs-meta); letter-spacing:.08em;
  text-transform:uppercase; color:var(--head); font-weight:600 }
/* **AT THE TOP OF ITS OWN CARD THE HEADING OWES NO EXTRA AIR** (measured, 390x844, 2026-11-24). The rule above
   was written when the heading sat UNDER the greeting's two sentences, and its 16px top margin was the air
   between them. When the list became a card of its own that margin landed inside the card on top of the
   card's own 16px padding, and the second card's first line sat 33px from the card's edge while the first
   card's sat 17px — the owner saw it before anybody measured it.
   THE CARD'S PADDING IS THE INSET, and it is the same 16px the greeting's h1 sits behind: with this line the
   two insets agree (17px, the extra 1px being the line box's own leading). SCOPED TO THE CARD, so
   .welcome .whead keeps the margin it was designed with for a heading under content, and the panel's own
   heading keeps its own rule untouched. */
#welcomerecent .whead { margin-top:0 }
/* THE ROWS ARE A LIST, NOT A CARD: .wsrow already carries its own border, hover and radius, and inside the
   welcome's card the last row's own bottom margin would double the card's padding. */
.welcome #welcomelist .wsrow:last-child { margin-bottom:0 }
/* **A RULE BETWEEN THE ROWS** (the owner, 2026-11-24): it separates one session from the next and nothing
   else — there is NO line between the open ones and the closed ones, because every row already says its own
   state (idle, closed) and a second way to say it would be one too many.
   DRAWN ON THE LINK AND NOT ON THE ROW: .wsrow carries a 1px transparent border and a 6px radius for its
   hover, so a border-top there would be a hairline with a curve at each end. The link has no radius, so the
   line is dead straight — and it sits BELOW the previous row's own bottom margin, so the gap and the line do
   not stack into two gaps at 390px. */
.welcome #welcomelist .wsrow + .wsrow .ws { border-top:1px solid var(--line) }
/* THE PICKER'S TWO SENTENCES (the owner's copy, 2026-11-24) are one thought in two lines -- where
   everything else is, then what to do -- so the second gets a line's worth of air and nothing more. BOTH are
   always on the page: what changes with the state is the second one's clause (the page script), never
   whether either one shows. */
#welcomewhat { margin-top:var(--sp-1) }
/* THE MARK IN THE GREETING (Xiaohu, 2026-10-11). Sized in em so it is the h1 own size and moves with the type
   scale, nudged down so it sits on the text baseline rather than floating above it. It paints in
   currentColor, which is the h1 colour -- so it is visible in both themes without a rule of its own. */
.welcome h1 .mark { display:inline-flex; align-items:center; margin-right:.5em; vertical-align:-.12em }
.welcome h1 .mark svg { width:1.15em; height:1.15em; display:block }
/* THE ACCOUNT LINE (account_line.ts), under the grant sentence: the words and the one button that changes
   the state are read together rather than a button on a line of its own. The sentences are .provnote (the
   sheet's dim note, which sets no display of its own) and the button is the ordinary .btn, so this rule is
   layout and nothing else. It matches on the home page only, which is the only page that carries the line. */
#account { display:flex; align-items:center; flex-wrap:wrap; gap:var(--sp-2) }
/* IN THE SIDEBAR IT IS A COLUMN: the panel is a narrow column, so the sentence and the one
   button stack instead of fighting for one line. Same block, the width decides the shape. */
/* THE ACCOUNT BLOCK'S AIR BELOW THE ROW is the drawer's ONE STEP inside a group (--sp-2, 8px), and only below:
   the control row above it is a peer of Settings, and peers are close. It used to be 8px on both sides, which
   put its peer 8px further away than the row under it was from the label - the inversion the owner's screenshot
   named. */
#panel #account { display:grid; justify-items:start; gap:var(--sp-1); padding:0 0 var(--sp-2) }
#panel #account .provnote { margin:0 }
/* **WHAT THE INVITATION ADDS** (shared/account_line.ts; the owner, 2026-11-24): the one sentence a machine with
   no account reads, above the press. It is a PARAGRAPH of its own and not a longer state word: the state
   (<a>loom</a> on your phone) is the row, and this is what a person GETS by pressing - the app's only growth
   entry point is the one place a sentence about the benefit belongs. It wraps: it is two short lines at 390,
   which is why it is not nowrap like the row. */
#panel #account .acctget { margin:0; font-size:var(--fs-meta); color:var(--dim) }
/* **THE ACCOUNT ROW: THE STATE, THE DOT, AND THE DOOR** (owner's ruling, 2026-11-09, card
   t20261109-232902-a23b; it was 'Xiaohus-MacBook-Air, a dot, account' on 2026-10-29). THE WORD IS THE FACT
   NOW - 'reachable from another device', 'reconnecting since 12:04', or 'not reachable from another device' -
   and it holds the place the machine's name held.

   **AND SO THE ROW WRAPS, WHICH IT DID NOT BEFORE** - measured, not preferred: the panel's column is 300px at
   its widest (390px phone, the drawer's own min(300px, 85vw)) and 'not reachable from another device' is 192px of text, so
   with the dot and the door on the same line the phrase ELLIPSIZED to 'not reachable from another...' - the
   tail of the sentence is the part that says what it is, so a one-line row would have clipped exactly the words
   this ruling put there. The old row COULD not wrap because its first word was a hostname, which is the one
   thing an ellipsis may eat. So: flex-wrap, no white-space:nowrap, and no text-overflow - the state takes
   the lines it needs and the dot and the door stay together on the last one. TWO LINES AT 390 (about 36px), and
   it is the price of a sentence that can be read; the rig measures that nothing is clipped
   (test/browser-test/account_row_shots.ts). */
#panel #account .acctrow { display:flex; align-items:center; flex-wrap:wrap; gap:var(--sp-2); margin:0;
  font-size:var(--fs-meta); color:var(--dim); min-width:0; justify-self:stretch }
// TWO LINES AT EVERY WIDTH AND NOT ONE PLUS AN ORPHAN: the state takes a line of its own (100% of the
// row), so the dot and the door always share the second one. Measured the other way first - flex:1 1 auto
// left the dot stranded at the end of line one and account alone on line two, which reads as three items.
#panel #account .acctrow .acctstate { flex:1 1 100%; min-width:0 }
#panel #account .acctrow .dot { flex:none; margin:0 }
#panel #account .acctrow .acctlink { flex:none; text-decoration:underline }
/* **THE PHONE BESIDE THE PRESS** (owner's ruling, 2026-11-09): the one drawing shared/phone_icon.ts holds,
   sized by the text it stands beside rather than by a number of its own, so a press that grows its font grows
   its glyph. vertical-align is what keeps it on the text's own line: an inline SVG sits on the baseline, and a
   1em box on the baseline rides high. This is the sheet's only icon rule for a press. */
#panel #account .btn svg { display:inline-block; width:1em; height:1em; vertical-align:-.125em;
  margin-right:var(--sp-1) }
/* The workspace column starts under the tab row, as the app panel does (see #tabs), and it does so at every
   width: on a phone it is the drawer (the media query below), and a fixed box has to be told where the row
   ends, since nothing in flow can push it. */
#panel { top:var(--tabsh, 0px) }
/* THE WORKSPACE LIST IS SHOWN OR HIDDEN, by #menu at the top row's left end -- no rail (Xiaohu, 2026-09-27,
   unified-panels (a)). Two layouts, one control:

   DESKTOP pushes. body data-side="hidden", written by the page script and remembered as loom.side, takes the
   column away and gives the log and the composer its width. The top row and the app panel are positioned
   from the viewport, so neither moves. By the exact complement of the phone query, so a remembered
   "hidden" cannot reach the phone layout.

   PHONE overlays. The list is a DRAWER over whatever is showing, the app included, with #scrim dimming the
   rest; body data-drawer="open" shows both, and nothing remembers it (a phone starts closed). No z-index --
   #scrim and #panel come after #app in the body, so document order paints them over it, and they start
   at --tabsh, so the top row is never covered. */
#scrim { display:none }
@media not all and (max-width: 720px) {
  body[data-side="hidden"] #panel { display:none }
  body[data-side="hidden"] #log { padding-left:var(--sp-4) }
  body[data-side="hidden"] #welcome { padding-left:var(--sp-4) }
  body[data-side="hidden"] #bar { margin-left:0 }
  body[data-side="hidden"] main { padding-left:var(--sp-4) }
}
@media (max-width: 720px) {
  #log { padding-left:0 }
  #welcome { padding-left:0 }
  #bar { margin-left:0 }
  /* NOTHING FOCUSABLE BELOW SIXTEEN PIXELS. This is the invariant the iOS zoom keys on, kept even now that the
     base itself is 16px, so that a later change to the base cannot silently re-arm the zoom on the one control
     a phone always focuses. viewport maximum-scale is still deliberately NOT set: it breaks pinch-zoom for
     everyone, and iOS has ignored it since 10. */
  /* LITERAL AND NOT var(--fs-body), which is the point of the invariant: this rule has to hold even if the base
     changes, or a later base change silently re-arms the zoom. */
  /* #renamebox IS THE SECOND OF THEM (Xiaohu, 2026-10-02): the rename DIALOG's field, which is 14px in
     PANEL_CSS and which a phone focuses by itself the moment a rename opens -- so without this line iOS
     re-arms its zoom on the very dialog that was meant to make renaming work on a phone. The ID SELECTOR
     is load-bearing: a class would lose to the dialog's own rule for that field. */
  /* **AND THE MODEL FORM'S SIX BOXES ARE THE THIRD** (2026-10-05): a row's 'edit' and 'add model' open the
     form and put the caret in its first box (client/panel.js, provFocusForm), so on a phone these are fields
     a press focuses - the same shape as the rename dialog above, and so the same rule. An ID each, so no
     class in PANEL_CSS can take the size back and re-arm the zoom on a field somebody just asked for. */
  #in, #renamebox, #provname, #provmodel, #provurl, #provenv, #provmaxctx, #provmaxtok { font-size:16px }
  /* **THE DEVICE PANEL'S TWO VERBS NEEDED A THUMB'S TARGET, AND NO LONGER GET ONE FROM HERE** (2026-10-06;
     superseded 2026-11-26). They were ordinary .btn at var(--sp-1) vertical padding, which measured 31px tall at
     390x844 in a real browser - a target a person misses - so a phone was given sp-2 and this rule's extra room.
     Both are the PAGE'S ROW now: revoke is a row action that spans its whole 44px row (.modelact's rule) and
     revoke all is a block action row (.blockact, min-height 44). The target is the row's, and a padding here
     would only move the word off the column every other row's actions share - which is the alignment this page
     was just made to have. DELETED rather than kept as a no-op. */
  main { padding-left:var(--sp-4) }
  #panel { display:none; position:fixed; top:var(--tabsh, 0px); left:0; bottom:0; width:min(300px, 85vw);
    border-right:1px solid var(--line); border-bottom:0; padding:var(--sp-3) var(--sp-3) }
  #panel h2 { display:block }
  body[data-drawer="open"] #panel { display:block }
  /* IT HIDES WHAT THE DRAWER COVERS, AND IT USED TO DIM IT AT 70% -- measured 2026-10-15 at 390x844, a real
     browser, and it is Xiaohu's screenshot: the drawer is 300px of a 390px screen, so the page behind it was
     legible in the 90px beside it, CUT MID-WORD at the drawer's own edge ('ling', 'e all', 'te', 'the'), which
     reads as a rendering fault rather than as a list over a page. An opaque fill is the one-line answer and it
     cannot be forgotten by a later page section, which is why it is here and not a rule per column. The scrim
     still TAKES THE PRESS that closes the drawer (client/panel.js, its own listener). */
  #scrim { position:fixed; top:var(--tabsh, 0px); left:0; right:0; bottom:0; background:var(--bg) }
  body[data-drawer="open"] #scrim { display:block }
  /* THE CARD FITS A PHONE, and this is a reported bug (2026-09-30): its row cells were nowrap, so a long
     status -- the longest one is a stalled row's, which carries the reason it was parked -- made the grid
     wider than the card's own cap and the text left the screen.
     The rate column alone stays nowrap, so the numbers keep their column; names and statuses wrap. */
  #agentcard { white-space:normal }
  #agentcard .rate { white-space:nowrap }
  /* WHAT THIS LINE IS NOW (Xiaohu, 2026-10-02): THE DOT, and not the name. The dot is the one signal a
     CLOSED drawer cannot give -- running, stalled, failed -- and the name is one press away in the list,
     which is where a desktop reads it from already (#where is display:none above that width). Hiding it is
     what the rule below does; the name stays in the markup and drawPanelWhere still writes it.

     THE FLOOR THAT STOOD HERE WENT WITH THE NAME. It was 8ch of this row's 14px monospace, about 67px,
     picked so a one-word session name showed whole; a line that carries a dot and no text needs the dot's
     OWN width instead -- 7px plus the 5px of margin .dot carries, both from .dot above -- and nothing more,
     so there is no text left to ellipsise and no floor left to defend.

     flex:0 auto AND NOT 0 1000 auto: the name was the only box in this line that could give up width, and
     the 1000 was there to make it do exactly that first. With the name hidden there is nothing to shrink,
     so the line is only as wide as the dot it shows.

     THE TOOLTIP MOVED WITH THE FACT: drawPanelWhere puts the same string it used to put on the name -- the
     session, where it works, and what the dot means -- on THIS node too, the one a phone actually sees. */
  #where { display:flex; align-items:center; flex:0 auto; min-width:12px; overflow:hidden;
    color:var(--fg); white-space:nowrap }
  #wheredot { flex:none }
  #wherename { display:none }
}
`;
