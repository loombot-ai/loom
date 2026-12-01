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

import { keepFocus } from "./focus.js";

/**
 * ONE SESSION, AS A ROW. The picker's shape (`pick`) is the same drawing with the action strip left out and a
 * different second line, which is why it is a field here and not a second function.
 */
export function row(state) {
  const w = state;
  const row = document.createElement("div");
  row.className = "wsrow" + (w.here ? " here" : "");
  const a = document.createElement("a");
  a.className = "ws";
  // A ROW WITH NO ADDRESS IS NOT A LINK: `a.href = ""` is a link to THIS page, so the attribute is left off and
  // the document's own handler answers a press instead of the browser navigating.
  if (w.href !== "") a.href = w.href;
  const top = document.createElement("div");
  // **THE FOUR NAMES ARE THE ROW'S CONTRACT** (2026-11-29): `.rowname`, `.rowfacts`, `.rowacts` and the row",
  // itself are what any page draws a row with - the panel's words were `.top`, `.about` and `.acts`, which said",
  // nothing about what they were and could not be shared with a page that is not the panel.
  top.className = "rowname";
  const name = document.createElement("span");
  name.className = "name";
  // **A ROW HAS A DOT ONLY WHEN ITS STATE IS A FACT ABOUT IT** (owner, 2026-11-30: `不是所有的row都要一个圆点`).
  // The panel's rows are live things - running, idle, parked - and the dot is that reading. A row whose state is
  // not a reading (a session on the account's traces page, which is closed because it is finished) draws none:
  // a dot that is always the same colour is decoration, and decoration on every row is noise.
  const reading = w.word || w.dot;
  if (reading) {
    const dot = document.createElement("span");
    dot.className = "dot " + reading;
    name.appendChild(dot);
  }
  name.appendChild(document.createTextNode(w.pick ? (w.title || w.last || "") : w.title));
  name.title = w.last || w.title;
  const st = document.createElement("span");
  st.className = "status";
  // THE STATE'S WORD, unless a caller overrode it (`opening` while a session is being started).
  st.textContent = w.word || w.statusWord;
  top.appendChild(name);
  top.appendChild(st);
  a.appendChild(top);
  const about = document.createElement("div");
  about.className = "rowfacts";
  about.textContent = w.about;
  a.appendChild(about);
  row.appendChild(a);
  if (w.pick) return row;
  // **A CALLER MAY BRING ITS OWN ACTIONS** (2026-11-30): a row whose presses are not a menu - a run's `download`
  // and its trash - hands the strip in as `acts`, and this function appends it instead of drawing the panel's
  // trigger. The strip is the SAME class and the same place, so a run's row and a session's row are one drawing
  // with two sets of presses.
  const acts = w.acts || document.createElement("div");
  acts.className = w.menuOpen ? "rowacts menuopen" : "rowacts";
  if (!w.acts) {
    const fill = document.createElement("a");
    fill.className = "fill";
    if (w.href !== "") fill.href = w.href;
    fill.setAttribute("tabindex", "-1");
    fill.setAttribute("aria-hidden", "true");
    keepFocus(fill);
    fill.onfocus = function () {
      if (a.focus) a.focus();
    };
    acts.appendChild(fill);
  }
  if (w.acts) {
    row.appendChild(acts);
    return row;
  }
  const dots = document.createElement("button");
  dots.type = "button";
  dots.className = "act dots";
  dots.setAttribute("data-focus", w.id + " dots");
  dots.textContent = "\u22ef";
  dots.title = "stop or delete " + w.title;
  dots.setAttribute("aria-haspopup", "menu");
  dots.setAttribute("aria-expanded", w.menuOpen ? "true" : "false");
  dots.onclick = w.onDots;
  acts.appendChild(dots);
  if (w.menuOpen && w.sheet) acts.appendChild(w.sheet);
  row.appendChild(acts);
  return row;
}
