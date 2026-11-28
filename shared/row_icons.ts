// THE DRAWER'S THREE MARKS: A PHONE, A GEAR AND A PLUS (the owner, 2026-12-02).
//
// The drawer's three boxed rows - the machine's account press, `Settings`, and `new session…` - were three rows with
// one mark between them: the machine's phone sat in front of its own words and the other two led with nothing, so the
// column read as one row that had something and two that did not. His correction is that EVERY row leads with a mark,
// in the same place, drawn the same way.
//
// ONE DRAWING PER ROW, ONE SET OF ATTRIBUTES, ONE PLACE THEY ARE WRITTEN. The phone already existed here
// (`./phone_icon.ts`), and it is copied from loom-hq's `apps/shared/ui/phone.ts` under a test that holds the copy;
// the gear and the plus are written here, in the same 24x24 box, with the same stroke, the same caps and joins, and
// `stroke="currentColor"` - so the mark takes the ink of the row it sits in and a theme is one decision, not three.
//
// WHY `aria-hidden` AND NOT A LABEL: every one of these rows says its own word beside the mark (`Settings`,
// `new session…`, and the account's address or the word `account`), and a mark that repeated the word would make a
// screen reader say it twice. That is the same argument `machines.ts` `TRASH_ICON` makes for the same attributes.
//
// THE SIZE IS NOT HERE. A mark is sized by the text it sits beside - `1em` square, spent by the stylesheet
// (`#panel .open .rowicon`) - so the drawer's three rows cannot come to three sizes, and the account page's own phone
// (a different context, with its own rule) keeps the size it already had.
import { PHONE_SVG } from "./phone_icon.ts";

/** The attributes every mark shares: one box, one stroke, no fill, and the ink of whatever it sits in. */
const ATTRS =
  'viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor"' +
  ' stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"';

/**
 * THE GEAR: a ring with teeth and a hub, drawn as one path so it is one shape at any size.
 *
 * The teeth are the outer path's own wobble rather than separate rectangles: at 1em a separate tooth is a sub-pixel
 * rectangle, and eight of them read as a smudge. The hub is the inner circle, and the gap between it and the ring is
 * what makes the drawing a gear rather than a flower.
 */
const GEAR_PATHS =
  '<path d="M12 1.6 13.02 1.65 13.85 2.68 14.5 3.77 15.29 4.05 16.05 4.42 17.28 4.1 18.6 3.96 19.35 4.65 20.04 5.4 19.9 6.72 19.58 7.95 19.95 8.71 20.23 9.5 21.32 10.15 22.35 10.98 22.4 12 22.35 13.02 21.32 13.85 20.23 14.5 19.95 15.29 19.58 16.05 19.9 17.28 20.04 18.6 19.35 19.35 18.6 20.04 17.28 19.9 16.05 19.58 15.29 19.95 14.5 20.23 13.85 21.32 13.02 22.35 12 22.4 10.98 22.35 10.15 21.32 9.5 20.23 8.71 19.95 7.95 19.58 6.72 19.9 5.4 20.04 4.65 19.35 3.96 18.6 4.1 17.28 4.42 16.05 4.05 15.29 3.77 14.5 2.68 13.85 1.65 13.02 1.6 12 1.65 10.98 2.68 10.15 3.77 9.5 4.05 8.71 4.42 7.95 4.1 6.72 3.96 5.4 4.65 4.65 5.4 3.96 6.72 4.1 7.95 4.42 8.71 4.05 9.5 3.77 10.15 2.68 10.98 1.65Z"/>' +
  '<circle cx="12" cy="12" r="3.1"/>';

/** THE PLUS: two strokes, the same length, crossing at the centre of the box. */
const PLUS_PATHS = '<path d="M12 5.5v13"/><path d="M5.5 12h13"/>';

/** One mark, in the box and the stroke every mark here shares. `cls` is the page's own name for it. */
function mark(cls: string, paths: string): string {
  return '<svg class="' + cls + '" ' + ATTRS + ">" + paths + "</svg>";
}

/**
 * THE PHONE, AS A DRAWER ROW'S MARK: `./phone_icon.ts`'s DRAWING with this file's attributes. The two differ in one
 * thing that is not a drawing - the phone's own copy is compared byte for byte against loom-hq's, so its attributes
 * are the ones that copy needs - and re-stating them here is what keeps that test about the drawing and this file
 * about the drawer.
 */
export const PHONE_MARK = '<svg class="rowicon" ' + ATTRS + ">" +
  PHONE_SVG.replace(/^<svg[^>]*>/, "").replace(/<\/svg>$/, "") + "</svg>";

/** `Settings`: the gear. */
export const GEAR_MARK = mark("rowicon", GEAR_PATHS);

/** `new session…`: the plus. */
export const PLUS_MARK = mark("rowicon", PLUS_PATHS);
