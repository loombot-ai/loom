// deno-lint-ignore-file no-var no-inner-declarations
// THE `var` IS THE PANEL'S OWN SPELLING (client/panel.js carries the same ignore): these modules are
// concatenated into one served script by tools/page_build.ts, and a `let` in one of them is a name the
// next one cannot redeclare.
// THE MENUS: ONE OPEN AT A TIME, AND A PRESS ANYWHERE ELSE SHUTS IT (2026-12-05).
//
// **THIS WAS `client/panel.js`'s, AND ONLY THE PANEL COULD HAVE IT.** The registry and the two closers
// lived in a 6,000-line file, so the account page - which has a menu too - could not reach them and grew
// its own `<details>`, which the browser closes only when its own summary is pressed. The owner asked for
// the same behaviour twice, in two places, and got it once.
//
// A MENU REGISTERS HERE: a name, how to ask whether it is open, and how to close it. Opening one calls
// `shutMenu` with its own name; anything else that is open closes first. A press outside every open menu
// shuts it, and Escape shuts the topmost layer - the same registry, ranked, so a dialog over a menu takes
// the key and the menu under it does not.

/** Every registered menu, in the order they registered. */
var menus = [];

/**
 * REGISTER A MENU. `open` answers whether it is showing; `close` puts it away. Both are the caller's, because
 * only the caller knows what showing means - a state variable for the panel's row menu, a class for a page's.
 */
export function menuLayer(name, open, close) {
  menus.push({ name: name, open: open, close: close });
}

/** The menu that is open, or null. At most one, because every opener shuts the others first. */
export function openMenuLayer() {
  for (var i = 0; i < menus.length; i++) {
    if (menus[i].open()) return menus[i];
  }
  return null;
}

/**
 * Shut whatever menu is open, and say whether there was one. `keep` names the menu that is OPENING, which has
 * nothing to shut and must not be mistaken for one that does.
 */
export function shutMenu(keep) {
  var m = openMenuLayer();
  if (!m || m.name === keep) return false;
  m.close();
  return true;
}

/** Every registered ESCAPE layer, highest rank first when asked. */
var escLayers = [];

/**
 * REGISTER AN ESCAPE LAYER. A layer is `{name, rank, open, escape}` and the listener takes the OPEN layer with
 * the HIGHEST rank: the top of the stack is the only one that hears the key, so nothing below it closes either.
 */
export function escLayer(name, rank, open, escape) {
  escLayers.push({ name: name, rank: rank, open: open, escape: escape });
}

/** The TOPMOST open layer, or null. No ties: every rank is written down once. */
export function escTop() {
  var top = null;
  for (var i = 0; i < escLayers.length; i++) {
    var l = escLayers[i];
    if (!l.open()) continue;
    if (!top || l.rank > top.rank) top = l;
  }
  return top;
}

// **A PRESS OUTSIDE EVERY MENU SHUTS THE OPEN ONE**, at the document, so there is no overlay element and
// nothing to unbind. A press that started INSIDE an open menu's own element is left alone: that is what keeps
// a trigger a toggle and a press on another trigger a switch rather than a close.
//
// The walk upwards is parentNode, not closest(): by the time this runs the trigger's own handler may have
// rebuilt the list, so the node that was clicked is detached. A removed subtree keeps its parents, so the
// walk still answers the question correctly.
/**
 * DOES THIS NODE KEEP THE MENU OPEN? Two spellings, because two kinds of node answer it: a real element carries
 * the attribute (and `dataset`), and the fake DOM the page tests build carries `getAttribute` only. A node that
 * says yes anywhere on the walk up keeps the menu open - the menu itself, and the strip it came out of.
 *
 * AND `getAttribute` IS NOT GUARDED, on purpose: a node on this walk is an element, and an element always has
 * it. A `typeof` here would be a tombstone - a branch no request reaches - which is what `tools/probe_gate.ts`
 * refuses, and it refused this line the first time it was written.
 */
function keeps(node) {
  if (node.dataset && node.dataset.menuKeep !== undefined) return true;
  if (node.getAttribute("data-menu-keep") !== null) return true;
  return false;
}

document.addEventListener("click", function (event) {
  var open = openMenuLayer();
  if (open === null) return;
  // A NODE SAYS IT KEEPS THE MENU OPEN WITH `data-menu-keep`, and the walk is parentNode because the clicked
  // node may already be detached (the trigger's own handler rebuilt the list): a removed subtree keeps its
  // parents, so the walk still answers correctly and closest() would not.
  for (var n = event.target; n; n = n.parentNode) {
    if (keeps(n)) return;
  }
  open.close();
});

document.addEventListener("keydown", function (event) {
  if (event.key !== "Escape" && event.key !== "Esc") return;
  var top = escTop();
  if (!top) return;
  top.escape();
});
