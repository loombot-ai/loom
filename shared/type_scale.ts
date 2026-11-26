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
export const TYPE_CSS = `
:root {
  --type-title:20px; --lh-title:1.2;
  --type-body:16px; --lh-body:1.5;
  --type-label:14px; --lh-label:1.4;
  --type-meta:12px; --lh-meta:1.5;
}
/* **A ROW**: a hairline above, the page's one gap as its padding, one line of content at the left and the row's
   actions in one column at the right. THE THIRD THING IT GUARANTEES IS THE THUMB TARGET: 44px, always. */
.row { display:flex; align-items:center; gap:var(--sp-2); width:100%; box-sizing:border-box;
  min-height:44px; margin:0; padding:var(--sp-3) 0; background:none; border:0;
  border-top:1px solid var(--line); color:var(--fg);
  font-size:var(--type-label); line-height:var(--lh-label); text-align:left }
/* **A ROW'S ACTION**: plain text, one size, one weight, in the row's right-hand column. NOT a box - see
   shared/settings_view.ts for why the words are the drawing and an icon is not - and the PRESS IS THIS BOX, so a
   finger on the row's empty side cannot set it off. */
.rowaction { flex:none; align-self:stretch; display:flex; align-items:center; min-height:0;
  margin:calc(-1 * var(--sp-3)) 0; padding:0 var(--sp-1); background:none; border:0;
  color:var(--dim2); font:inherit; font-size:var(--type-meta); line-height:var(--lh-meta); cursor:pointer }
/* **A DOT**: one bit, drawn. Never the only carrier of a fact: it always has an aria-label or a word beside it. */
.dot { display:block; width:.55em; height:.55em; border-radius:50%; background:var(--dim); flex:none }
.dot.on { background:var(--ok) }
/* **A LABEL**: a name over the thing it names, never a heading level of its own. */
.label { margin:0; font-size:var(--type-label); line-height:var(--lh-label); color:var(--dim) }
/* **A FIELD**: every input, button and select on the page takes this, which is what stops an input from falling back
   to the user agent's own font - the defect this file was written for. */
.field { font-family:inherit; font-size:var(--type-body); line-height:var(--lh-body); color:var(--fg);
  background:var(--bg); border:1px solid var(--line-hover); border-radius:4px;
  padding:var(--sp-1) var(--sp-2) }
/* **A COMMIT**: the one boxed control per form, right aligned. Nothing else on the page wears a box. */
.commit { font-family:inherit; font-size:var(--type-body); line-height:var(--lh-body);
  padding:var(--sp-1) var(--sp-3); border-radius:6px; cursor:pointer;
  background:var(--bg); color:var(--dim2); border:1px solid var(--line) }
`;
