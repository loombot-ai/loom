/**
 * A PRESS. An `href` makes it an `<a>`, so a press that is an ADDRESS can never post - the same rule `Row` follows
 * for a row with no address (owner, 2026-12-01: 没有href的时候不应该用<a>).
 *
 * THE CLASSES ARE THE PRODUCT'S, NOT THIS FILE'S: `.blockaction` and `.commit` are `loom/shared/type_scale.ts`'s
 * vocabulary, drawn by the account page's sheet and by the panel's, so a press built here and a press built there
 * are one control. `danger` is the same pair with the sheet's danger ink.
 */
export function Button(state) {
  const s = state || {};
  const href = typeof s.href === "string" ? s.href : null;
  const el = document.createElement(href === null ? "button" : "a");
  if (href === null) el.type = "button";
  else el.href = href;
  el.className = s.kind === "danger"
    ? "blockaction danger"
    : s.kind === "primary" && href === null
    ? "commit"
    : "blockaction";
  el.textContent = s.children || "";
  if (s.attributes) {
    for (const name of Object.keys(s.attributes)) el.setAttribute(name, String(s.attributes[name]));
  }
  // **NO CAPABILITY CHECK** (the probe gate, 2026-12-03): the page, its bundle and the daemon ship together, so a
  // branch for a caller that might not pass a press is a branch nothing can reach. A caller with no press leaves it
  // undefined, and a press that fires on undefined is a bug report rather than a page that quietly does nothing.
  el.onclick = s.onPress;
  return el;
}
