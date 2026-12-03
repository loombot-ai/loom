// **THE TYPE SCALE, AND IT IS FOUR SIZES** (the owner, 2026-11-26: "输入框字体大小也不对,你没有用css吗?为什么每个
// 元素风格都不同?"). The complaint was not a taste: the form's `<input>` rendered LARGER than the `name` label beside
// it, because that input was left to the user agent's own font while every other element carried a size of its own.
// So the page has no type scale at all - it has N LOOKS THAT HAPPEN TO SIT TOGETHER.
//
// WHAT REPLACES IT: four sizes and four line-heights, named, and NO ELEMENT ON THE PAGE SETS A SIZE OR A LINE HEIGHT
// OF ITS OWN. Every one takes a token by class. The sizes are the sheet's existing ones (theme.ts --fs-body 16,
// --fs-ui 14, --fs-meta 12) plus one for the page's title, so this is a NAME for what the palette already said rather
// than a fourth opinion about it.
//
//   --type-title  20px  the page's own title, and nothing else
//   --type-body   16px  CONTENT and CONTROLS: a row's content, and every input, button and select
//   --type-label  14px  a label over something: the block labels, a field's own label, AND THE PROSE UNDER A
//                        BLOCK LABEL (the owner, 2026-11-28: an explanatory paragraph at the body's 16 read as
//                        heavily as the content it explained, so a note takes one step DOWN, with the label)
//   --type-meta   12px  the small print: a row's meta line, a row's actions, a sentence under a row
//
// AND THE LINE HEIGHTS ARE PART OF THE TOKEN, not left to the browser: two elements at the same size with different
// leading are two looks, which is the disease this file exists to end. A scale whose line heights are implicit is
// half a scale.
//
// THE SIX CLASSES BESIDE IT ARE THE PAGE'S WHOLE VOCABULARY - `.row`, `.rowaction`, `.dot`, `.label`, `.field`,
// `.commit` - and this page is their first user. A page that needs a seventh has found a real thing rather than a
// variation, which is the question the next person should be forced to ask.
//
// **AND CASE IS THE PAGE'S SECOND SCALE, IN THREE LAYERS, BECAUSE CASE HERE IS A MEANING** (the owner, 2026-11-28:
// the drawer's first row read `Disable remote access` - an ACTION wearing a THING's place - so one row's word
// changed with its state). Every label on a page is one of three things, and the case says which:
//
//   1  BLOCK LABEL   UPPER CASE      `SESSIONS`, `MODEL`                WHERE YOU ARE.
//   2  THING         Capitalised     `Settings`, `Remote access`        a place or a facility a person manages.
//   3  ACTION        lower case      `save`, `cancel`, `disable`,       what a press DOES - including a dialog's
//                                    `add a model`, `edit`, `delete`    title WHEN THE TITLE NAMES THE ACTION.
//
// WHAT THE THREE LAYERS DECIDE, and both of these were wrong once:
//
//   * A LABEL IN A THING'S PLACE NEVER OPENS WITH A PRESS VERB. The row says what the FACILITY is, in every state it
//     has; what a press does is the card the press puts up (`disable remote access`), and that is the only place a
//     verb belongs. `Enable remote access` / `Disable remote access` were two names for one row, so the row told a
//     person what pressing it would do instead of what it IS.
//   * A FACILITY'S STATE IS NOT PART OF ITS NAME. `Remote access` is one name whether it is on or off. The state is
//     the phone glyph's ink (green while this machine works, grey while it does not) and, beside it, `aria-pressed` -
//     so a reader that cannot see the colour is still told.
//
// WHERE IT IS HELD: `test/browser-test/role_gate.ts` role 11 (`the case`), which reads the rendered drawer, the
// settings page and every dialog BY CLASS - a row that names a place wears `.rowthing`, a row that does something
// wears `.rowact`, a press wears `.rowaction` / `.blockact` / `.btn` / the dialog's two controls, a block's heading
// wears `.blocklab` - and holds one claim per layer. A label that is none of the three is DECLARED there as a
// non-claim rather than quietly skipped: a row's own content (a session's name), an address, a field's label.
export const TYPE_CSS = `
:root {
  --type-title:20px; --lh-title:1.2;
  --type-body:16px; --lh-body:1.5;
  --type-label:14px; --lh-label:1.4;
  --type-meta:12px; --lh-meta:1.5;
  /* **TWO FACES, AND THE LINE BETWEEN THEM IS WHO WROTE THE WORDS** (owner, 2026-11-28): monospace is for what a
     MACHINE wrote - an identifier, a path, a model id, a count, a verb - and the proportional face is for what a
     PERSON wrote, which on these pages is the prose under a block label. The page's body stays monospace (it is
     mostly identifiers and controls); only the prose family switches. The home page is the exception that proves
     the rule: almost all of it is prose, so almost all of it is proportional, and it sets that on its own body. */
  --type-face-prose:ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
}
/* **A ROW'S ACTION**: plain text, one size, one weight, in the row's right-hand column. NOT a box - see
   shared/settings_view.ts for why the words are the drawing and an icon is not - and the PRESS IS THIS BOX, so a
   finger on the row's empty side cannot set it off. */
.rowaction { flex:none; align-self:stretch; display:flex; align-items:center; min-height:0;
  margin:calc(-1 * var(--sp-3)) 0; padding:0 var(--sp-1); background:none; border:0;
  color:var(--dim2); font:inherit; font-size:var(--type-meta); line-height:var(--lh-meta); cursor:pointer;
  text-decoration:none }
/* **A DESTRUCTIVE PRESS IS RED AND FLUSH RIGHT, IN EVERY SHEET THAT DRAWS A ROW** (owner, 2026-12-03, with the
   model list beside the door: the two disagreed). This pair lived only in the account sheet, so the account page
   and the door pushed a danger press to the right edge and the PANEL did not - one rule, three readers, and the
   reader that did not have it was the one nobody looked at. It is stated HERE, beside the shape it belongs to,
   because this file is the vocabulary every surface loads. */
.rowaction.danger { color:var(--danger-fg); margin-left:auto }
/* **A PRESS A SAVE WILL NOT READ IS DRAWN AS DISABLED** (2026-12-03): the one state every press on every surface
   shares - the panel's stop control greyed out in name only until this existed. */
.rowaction:disabled { opacity:.5; cursor:not-allowed }
/* **A DOT IS THE ROW'S** (2026-12-03): its size, its states and its ink are stated once, in
   shared/row_css.ts, beside the row that draws it. A second dot rule here was a second answer for the same mark. */
/* **A LABEL**: a name over the thing it names, never a heading level of its own. */
.label { margin:0; font-size:var(--type-label); line-height:var(--lh-label); color:var(--dim) }
/* **A FIELD**: every input, button and select on the page takes this, which is what stops an input from falling back
   to the user agent's own font - the defect this file was written for. */
.field { display:block; box-sizing:border-box; width:100%; font-family:inherit; font-size:var(--type-body);
  line-height:var(--lh-body); color:var(--fg);
  background:var(--bg); border:1px solid var(--line-hover); border-radius:4px;
  padding:var(--sp-1) var(--sp-2) }
/* **A COMMIT**: the one boxed control per form, right aligned. Nothing else on the page wears a box. */
.commit { display:flex; align-items:center; min-height:44px; font-family:inherit; font-size:var(--type-body); line-height:var(--lh-body);
  padding:var(--sp-1) var(--sp-3); border-radius:6px; cursor:pointer;
  /* **THE INK IS THE PAGE'S, NOT THE DIM ONE** (owner, 2026-11-30: a form's save was grey on grey, and it is
     the one control a form has). The dim ink was chosen for a box that should not shout; a COMMIT is the box
     that is the point of the form, so it takes the page ink and the hairline stays quiet. */
  background:var(--bg); color:var(--fg); border:1px solid var(--line) }
/* **A BOXED CONTROL IS NEVER UNDERLINED, IN ANY STATE** (the owner, 2026-11-26: the save control came out of the card
   with a line under it). On iOS a hover state STICKS after a tap, so an underline that arrives on hover can leave
   a box looking like a link with no way to unlook. Stated for every state rather than argued out of whichever rule
   happens to win. */
.commit, .commit:hover, .commit:active, .commit:focus { text-decoration:none }
/* **AND RED ONLY WHERE THE PRESS TAKES SOMETHING AWAY**: delete, revoke, and the whole list's revoke all. */
.commit.danger { color:var(--danger-fg); border-color:var(--danger-fg) }
.commit.danger:hover { color:var(--danger-fg); border-color:var(--danger-fg) }
`;
