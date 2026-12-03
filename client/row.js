// THE ROW'S SHAPE, WITHOUT THE PANEL'S STATE - the first half of the split the owner asked for (2026-11-29:
// `面板的组件用到其他页面上`). `client/panel.js` used to draw a row inline, wired to `panelMenuFor`, `panelTurn`,
// `panelWord` and `panelStatus`; a page that is not the panel cannot supply those, so it could not draw one.
//
// WHAT IS HERE IS THE DRAWING: a state object in, a DOM node out, and nothing read from a module-level variable.
// What is NOT here is the panel's half - what the dots mean, which menu is open, what a press does. Those stay in
// `panel.js`, which builds the state and hands it over.
//
// THE CONTRACT, in one place so a second caller can read it:
//
//   {
//     id, title, last, at, created, turns,   // the row's own facts
//     href,                                  // "" when the row has no address (it is then not a link)
//     here,                                  // draws the row as the one this page is showing
//     pick,                                  // the picker's shape: no action line
//     word,                                  // a word that overrides the state's (`opening`), or null
//     statusWord,                            // the status's own word, drawn beside the name
//     statusWordStrong,                      // true draws that word at the title's size and ink
//     status,                                // THE STATE CELL: a node (a dot, a check), or nothing for no cell
//     about,                                 // THE CONTENT LINE: a string, or a node
//     acts,                                  // THE ACTION LINE: a node, or nothing for no line
//     role,                                  // the ARIA role of the press, when the row is one of a set (radio)
//     checked,                               // true/false writes aria-checked; absent writes nothing
//   }
//
// **THE ROW IS THREE LINES IN ONE COLUMN** (owner, 2026-12-01: 先做简单的吧，对齐到点的左边缘). It was a grid of a
// status column and a content column, and an `auto` column is a column that can be widened by whatever a caller puts
// in it - measured on the relay's door, a row's name was pushed to zero width and its two presses stacked. There is
// no column here to be widened: the head is one flex line, and the content and the presses are lines under it.
//
// EVERY SLOT IS THE CALLER'S, AND NONE IS DRAWN HERE: a row with no `status` has no state cell, a row with no
// `acts` has no action line. The component decides nothing about what goes in them.

/**
 * ONE SESSION, AS A ROW. A row with no address is not a link, and `pick` is the same drawing with the action line
 * left out - which is why it is a field here and not a second function.
 */
export function Row(state) {
  const w = state;
  // **THE NODE IS NAMED SO IT CANNOT SHADOW THE FUNCTION** (2026-12-02): this local used to be called `row`, the same
  // name as the exported function, which shadowed it for the whole body. It worked only because nothing in the body
  // called `row()` - and a caller that did would have got a TypeError. `el` says what it is.
  const el = document.createElement("div");
  el.className = "wsrow" + (w.here ? " here" : "");
  // **A ROW WITH NO ADDRESS IS A BUTTON, NOT A LINK** (owner, 2026-12-01: 难道没有href的时候不应该用<a>？). An `<a>` with no
  // `href` is not a link: it has no role, no keyboard focus and no Enter key, and every handler on a page that
  // looks for a row's link will take it for one - which is how pressing a model row answered "that session has no
  // address". A row whose caller gave it no `href` is a row whose press is an ACTION, and a button is what an
  // action is drawn with.
  const a = document.createElement(w.href === "" ? "button" : "a");
  a.className = "ws";
  if (w.href === "") a.type = "button";
  else a.href = w.href;
  // **THE CALLER'S ROLE, WHEN THE ROW IS ONE OF A SET** (owner, 2026-12-02: 能给row加一个可选的role吗？): a candidate in a picker
  // is a radio, and the two attributes a radio needs are the browser's own - the component only hands them over. A row
  // with no role is a plain link or a plain press, which is every other row.
  if (typeof w.role === "string" && w.role !== "") a.setAttribute("role", w.role);
  if (typeof w.checked === "boolean") a.setAttribute("aria-checked", w.checked ? "true" : "false");
  // **THE HEAD IS ONE LINE: THE STATE CELL, THE NAME, THE WORD** (owner, 2026-12-01: 绿点留在名字左边). The cell is
  // the caller's node and the component decides nothing about it - a dot, a check, a word. It is a flex line with
  // `align-items:center`, so the mark sits on the name's own centre line whatever the type size is; the column it
  // used to be aligned to the top of the row instead, which is the dot a person saw sitting high.
  const head = document.createElement("div");
  head.className = "rowhead";
  if (w.status) {
    const cell = document.createElement("span");
    cell.className = "rowstatus";
    cell.appendChild(w.status);
    head.appendChild(cell);
  }
  const name = document.createElement("span");
  name.className = "name";
  name.appendChild(document.createTextNode(w.pick ? (w.title || w.last || "") : w.title));
  name.title = w.last || w.title;
  head.appendChild(name);
  // THE STATE'S WORD, unless a caller overrode it (`opening` while a session is being started). A row with no
  // word draws none: a finished thing has no state to report.
  const said = w.word || w.statusWord;
  if (said) {
    const st = document.createElement("span");
    // A WORD ABOUT THE ROW IS MUTED; A MARK THAT IS THE ROW'S OWN ANSWER IS NOT (2026-12-01: 勾用正文颜色和标题一样大).
    st.className = "status" + (w.statusWordStrong ? " strong" : "");
    st.textContent = said;
    head.appendChild(st);
  }
  a.appendChild(head);
  // THE CONTENT LINE IS THE CALLER'S TOO: a string is drawn as the row's facts, and a node is put there as it is.
  if (w.about !== undefined && w.about !== null && w.about !== "") {
    const about = document.createElement("div");
    about.className = "rowfacts";
    if (typeof w.about === "string") about.textContent = w.about;
    else about.appendChild(w.about);
    a.appendChild(about);
  }
  el.appendChild(a);
  if (w.pick) return el;
  // **THE ACTION LINE IS THE CALLER'S, AND ONLY THE CALLER'S** (owner, 2026-12-01: optional的动作行，都由caller传进去就好).
  // This function used to draw the panel's own strip - a fill and a menu trigger - and every other page deleted it
  // again. A row with no `acts` now has no action line at all.
  if (w.acts) {
    const acts = document.createElement("div");
    acts.className = "rowacts";
    acts.appendChild(w.acts);
    el.appendChild(acts);
  }
  return el;
}

/**
 * A LIST OF ROWS, AS ONE COMPONENT (owner, 2026-12-02: 那不能把ul也写成一个组件吗？叫rowlist？).
 *
 * WHY IT EXISTS: nine of the ten places this product draws rows draw them in a LIST, and every one of them had to say
 * the same three things itself - no bullets, no indent, a hairline between rows and not above the first. That is the
 * kind of rule that drifts one list at a time, so it is stated once here and a page marks its container with a call.
 *
 *   RowList(rows)   a list: no frame, a hairline between rows. A frame is a Card AROUND it (owner, 2026-12-03):
 *                  the border belongs to the block, not to the list.
 *
 * IT IS A <ul> AND EACH ROW IS AN <li>: a list of things is a list, and a screen reader says how many there are. The
 * row itself does not know what it is in - it is a div, and this is the only place that wraps it.
 */
export function RowList(rows) {
  const list = document.createElement("ul");
  list.className = "rowlist";
  for (let i = 0; i < rows.length; i++) {
    const item = document.createElement("li");
    item.appendChild(rows[i]);
    list.appendChild(item);
  }
  return list;
}

/**
 * **THE BOX AROUND A LIST** (owner, 2026-12-03: 边框归 card). The border belongs to the block; a list of rows has none
 * of its own. `.card` is the class the account page's sheet already draws, so a list wrapped here and a block the
 * server renders are the same box while both exist.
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

// **THE PRESS THAT GOES IN A ROW'S ACTION LINE IS THE BROWSER ONE** (owner, 2026-12-03). `Row` builds DOM, so the
// presses a caller hands it must be DOM too - the server set's `Button` answers a STRING, and a string in a
// DocumentFragment throws. Re-exported here so a page that draws rows has one import for everything a row needs.
export { Button } from "./button.js";
