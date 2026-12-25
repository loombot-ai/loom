/**
 * A CONTROL THAT A POINTER PRESS MUST NOT TAKE FOCUS FROM - the mechanism this tree uses wherever a press is
 * an ALTERNATIVE to the thing it sits on (a row's empty side, an app tab, the top row's controls): focus moves
 * on mousedown, while a click, a navigation and cmd/middle-click do not, so cancelling mousedown is what keeps
 * the caret where a person left it.
 *
 * Here and not in `client/panel.js` because a row drawn from `client/block.js` needs the same rule and
 * a second copy would be a second answer.
 */
export function keepFocus(el) {
  if (el) {
    el.onmousedown = function (e) {
      e.preventDefault();
    };
  }
}
