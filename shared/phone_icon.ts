// THE PHONE: ONE DRAWING, AND IT IS NOT DRAWN HERE (owner's ruling, 2026-11-09, card `t20261109-232902-a23b`).
//
// A press that says `Use from another device` reads faster with the thing it is about beside it, and the ACCOUNT
// PAGE says the same phrase about the same press (`apps/loom-account/src/blocks/machines.ts`, its empty state).
// THE ART IS ONE DRAWING IN TWO REPOSITORIES, copied rather than redrawn - the rule `shared/brand_icon.ts` was
// written for (loombot's mark is loom-hq's file, copied here, and the copy is allowed because a test holds the
// DRAWING): the source is `loom-hq/apps/shared/ui/phone.ts`, this repository cannot import from there, and
// `apps/loom-account/tests/phone_glyph_copy_test.ts` fails the day the two stop being one glyph.
//
// WHAT THE COPY KEEPS AND DROPS: the drawing entire (the viewBox, the body's rect and the speaker's path), the
// `stroke="currentColor"` that makes it the ink of the press it sits in, and `aria-hidden` - a label beside an
// icon already says what the control is, which is the argument `machines.ts` `TRASH_ICON` makes for the same
// attributes. The `class` is the page's own: `#panel #account .btn svg` sizes it here, and the account page's
// sheet sizes it there.
//
// ONE LINE, AND THAT IS DELIBERATE: the copy is compared as TEXT between the two repositories, so a line break
// in either one is a difference a test would report as a second drawing when it is only a reformatting.
export const PHONE_SVG =
  '<svg class="phone" viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="7" y="2.5" width="10" height="19" rx="2.5"/><path d="M11 5.5h2"/></svg>';
