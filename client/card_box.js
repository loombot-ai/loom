/**
 * A CARD: a bordered block, and nothing else. The FRAME is the whole of it - what goes inside is the caller's.
 *
 * THE BORDER BELONGS HERE AND NOT TO A LIST (owner, 2026-12-03: blocklist 不用带边框的选项而 card 是给边框的). A list of
 * rows has no frame of its own; a page that wants one wraps the list in a card. `.card` is the class the account
 * page's sheet already draws (apps/shared/page.css), so a block built here and a block the server still renders
 * are the same box while both exist.
 *
 * `tone: "tight"` is the card of ROWS - the sheet's `.card.tight`, which closes the gaps a list does not want.
 */
export function Card(state) {
  const el = document.createElement("div");
  el.className = state && state.tone === "tight" ? "card tight" : "card";
  if (state && state.id) el.id = state.id;
  if (state && state.children) {
    for (let i = 0; i < state.children.length; i++) el.appendChild(state.children[i]);
  }
  return el;
}
