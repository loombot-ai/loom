import { Button } from "./block.js";
// THE ACTION MENU, DRAWN FROM A LIST OF VERBS - the second half of the row split (owner, 2026-11-29).
//
// `client/panel.js` used to build this inline, wired to `panelStopping`, `panelTurn`, `panelCurrentSeen` and
// `runPanelVerb`. None of those belong to a menu; they belong to the panel. So the menu takes a list:
//
//   sheet({ items: [{ label, verb, danger, title, disabled, keepMenu }], onPress(verb) })
//
// and a page that is not the panel supplies its own list. The panel's own list is built in `panel.js`,
// where the decisions about which verbs a row offers live.

/**
 * ONE ACTION IN THE MENU. `keepMenu` is for STOP alone: the pressed control has to stay on screen to show that
 * it is working. Every other verb finishes by leaving the page or opening a card, so it closes the menu first.
 */
function actButton(item, onPress, yields) {
  // **A MENU PRESS IS THE PRODUCT'S PRESS** (2026-12-03): it was a `.act` of its own, which is why `row_css.ts`
  // carried a `.blockacts > .act` family that reached nothing - the menu is not inside a row's action line. The
  // vocabulary's `.blockaction` is the one button a page draws, and `.danger` is its destructive ink.
  const b = Button({ kind: item.danger ? "danger" : undefined, children: item.label });
  b.setAttribute("data-focus", item.focus);
  b.title = item.title;
  if (item.disabled) b.disabled = true;
  b.onclick = function (e) {
    // AIMED PAST THE SHEET? Then this is not this item's press. The rule is the CALLER's (`yields`), because
    // what counts as past the sheet is the panel's geometry and not this menu's.
    if (yields && yields(e)) return;
    onPress(item, e);
  };
  return b;
}

/**
 * THE OPEN MENU for one row: the verbs a caller names, stacked, built fresh on every draw.
 *
 * Not hidden-and-shown, because the panel empties its list and rebuilds every row on each redraw - so the open
 * state has to be an ID the caller holds, or a menu would close itself under your cursor while you read it.
 */
export function sheet(state) {
  const menu = document.createElement("div");
  menu.className = "sheet loom-menu-panel";
  // **THE MENU IS PART OF WHAT KEEPS IT OPEN** (2026-12-05): `client/menu.js` shuts a menu on a press
  // outside an element carrying this attribute, and the menu itself is the first such element.
  menu.setAttribute("data-menu-keep", "");
  menu.setAttribute("role", "menu");
  if (state.lead) menu.appendChild(state.lead);
  for (let i = 0; i < state.items.length; i++) {
    menu.appendChild(actButton(state.items[i], state.onPress, state.yields));
  }
  return menu;
}
