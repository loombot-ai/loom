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
//     pick,                                  // the picker's shape: no action strip, a different second line
//     word,                                  // a word that overrides the state's (`opening`), or null
//     dot, word: the status's own two,       // { dot: "idle", word: "idle" }
//     menuOpen,                              // this row's menu is the open one
//     about,                                 // the second line, already worded by the caller
//     onDots, onFillFocus, sheet,            // the panel's own behaviour, passed in
//   }
//
// EVERY FIELD IS EXPLICIT AND NONE IS OPTIONAL-BY-ACCIDENT: a caller that forgets `dot` gets a row with no dot,
// which is visible, rather than a row that silently borrows the panel's.

/**
 * ONE SESSION, AS A ROW. The picker's shape (`pick`) is the same drawing with the action strip left out and a
 * different second line, which is why it is a field here and not a second function.
 */
export function row(state) {
  const w = state;
  const row = document.createElement("div");
  row.className = "wsrow" + (w.here ? " here" : "");
  if (w.kind) row.className += " " + w.kind;
  // **THE STATUS COLUMN IS THE CALLER'S** (owner, 2026-12-01: 最左边一个optional的状态列，里面放绿点或者check之类。由caller决定).
  // It is a column of its own, OUTSIDE the link, so a page can put a dot, a check or a word in it, and a row that
  // has no state draws no column at all. The component decides nothing about what goes in it.
  if (w.status) {
    const column = document.createElement("div");
    column.className = "rowstatus";
    column.appendChild(w.status);
    row.appendChild(column);
  }
  const a = document.createElement("a");
  a.className = "ws";
  // A ROW WITH NO ADDRESS IS NOT A LINK: `a.href = ""` is a link to THIS page, so the attribute is left off and
  // the document's own handler answers a press instead of the browser navigating.
  if (w.href !== "") a.href = w.href;
  const top = document.createElement("div");
  // **THE FOUR NAMES ARE THE ROW'S CONTRACT** (2026-11-29): `.rowname`, `.rowfacts`, `.rowacts` and the row
  // itself are what any page draws a row with - the panel's words were `.top`, `.about` and `.acts`, which said
  // nothing about what they were and could not be shared with a page that is not the panel.
  top.className = "rowname";
  const name = document.createElement("span");
  name.className = "name";
  name.appendChild(document.createTextNode(w.pick ? (w.title || w.last || "") : w.title));
  name.title = w.last || w.title;
  top.appendChild(name);
  // THE STATE'S WORD, unless a caller overrode it (`opening` while a session is being started). A row with no
  // word draws none: a finished thing has no state to report.
  const said = w.word || w.statusWord;
  if (said) {
    const st = document.createElement("span");
    st.className = "status";
    st.textContent = said;
    top.appendChild(st);
  }
  a.appendChild(top);
  // THE CONTENT LINE IS THE CALLER'S TOO: a string is drawn as the row's facts, and a node is put there as it is.
  if (w.about !== undefined && w.about !== null && w.about !== "") {
    const about = document.createElement("div");
    about.className = "rowfacts";
    if (typeof w.about === "string") about.textContent = w.about;
    else about.appendChild(w.about);
    a.appendChild(about);
  }
  row.appendChild(a);
  if (w.pick) return row;
  // **THE ACTION LINE IS THE CALLER'S, AND ONLY THE CALLER'S** (owner, 2026-12-01: optional的动作行，都由caller传进去就好).
  // This function used to draw the panel's own strip - a fill and a menu trigger - and every other page deleted it
  // again. A row with no `acts` now has no action line at all.
  if (w.acts) {
    const acts = document.createElement("div");
    acts.className = w.menuOpen ? "rowacts menuopen" : "rowacts";
    acts.appendChild(w.acts);
    row.appendChild(acts);
  }
  return row;
}
