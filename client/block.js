// THE BLOCK, THE LIST AND THE TITLE - the product one drawing, without the panel state (owner, 2026-11-29:
// the panel components used on other pages). client/panel.js used to draw a row inline, wired to panelMenuFor,
// panelTurn, panelWord and panelStatus; a page that is not the panel cannot supply those, so it could not draw
// one.
//
// WHAT IS HERE IS THE DRAWING: props in, a DOM node out, and nothing read from a module-level variable. What is
// NOT here is the page half - what the dots mean, which menu is open, what a press does. Those stay in
// panel.js, which builds the props and hands them over.
//
// THE SHAPE IS Block BELOW, and Title and List beside it. The old Row(state) contract - eighteen fields, here,
// pick, status, about - is gone with the component: see the card the owner filed on 2026-12-04.

// THE BLOCK - one title, one body, one action line - and the two things that go with it.
//
// **THE ROW PATTERN IS THE PRODUCT'S BLOCK** (owner, 2026-12-04: 我们有一个row的pattern，一个title，右边一个状态组件，
// 下面是内容，再下面是actions). It was `Row()`, an 18-field object whose callers each filled a different subset,
// and the account page's four cards were the same shape drawn again by hand. One component draws a list row and
// a card; what makes it one or the other is the Title a page passes.
//
// THE SHAPE:
//
//   Block({
//     titleL: node | null,   // left: a mark (a dot, a check)
//     title:  node,          // centre: Title({ size }) - the only slot that is required
//     right:  node | null,   // right: a word (online, a check) or a press (edit)
//     body:   node,          // the content line, or a node
//     acts:   node | null,   // the action line; null draws none
//     href,                  // "" is not a link: the press is then an ACTION, drawn as a button
//     current,               // the block this page is showing: tint, weight, aria-current
//     role, checked,         // a picker's block: role="radio" and aria-checked
//   })
//
// **EVERY SLOT IS A NODE, AND NONE IS A STRING.** A slot that took `string | node` would make the component ask
// what it was given, and then ask again for the next slot. One type per slot, and the component never guesses.
//
// **THREE FIELDS BECAME TWO.** `here`, `checked` and `pick` were three names for two ideas and one non-idea:
// `current` is the block this page is showing (tint, weight, `aria-current`), `checked` is a picker's selection
// (which is a different question - a list can have one row selected and another one open), and `pick` was a
// third name for `acts: null`.

/**
 * ONE TITLE, AT ONE OF TWO SIZES THE TYPE SCALE HAS - `row` (the label size, 14), `card` and `welcome` (the body
 * size, 16). A title is one thing and its size is a parameter, so there is no `RowTitle` beside a `CardTitle` -
 * there is `Title({ size })`. `hero` is gone: 20px had no caller.
 *
 * `wrap: true` is the one exception to a title's single line: a title a person CHOOSES BETWEEN (a model row) is
 * drawn whole and wraps, because an ellipsis there hides the half the choice is about.
 *
 * THE SIZE IS A CLASS, NOT A FONT SIZE: `.block-row`, `.block-card` and `.block-hero` are stated in
 * `shared/loom.css` beside the scale they spend, so a slot never carries a number and a page cannot drift.
 */
export function Title(props) {
  const el = document.createElement("span");
  el.className = "blocktitle " +
    (props.size === "card"
      ? "block-card"
      : props.size === "welcome"
      ? "block-welcome"
      : "block-row") +
    // A TITLE A PERSON CHOOSES BETWEEN WRAPS rather than ending in an ellipsis (shared/product.css `.block-wrap`).
    (props.wrap === true ? " block-wrap" : "");
  if (typeof props.children === "string") el.textContent = props.children;
  else if (props.children) el.appendChild(props.children);
  return el;
}

/**
 * THE BLOCK, IN THE DOM. A `div`, always - `<li>` is legal only inside a list, and an account card is a child of
 * `main`. `List` builds the `ul` and the `li`; this component does not know what it is in.
 */
export function Block(props) {
  const p = props;
  const el = document.createElement("div");
  el.className = "block" + (p.current ? " current" : "") + (p.className ? " " + p.className : "");
  // **A BLOCK WITH NO ADDRESS IS A BUTTON, NOT A LINK** (owner, 2026-12-01: 难道没有href的时候不应该用<a>？). An `<a>`
  // with no `href` has no role, no keyboard focus and no Enter key, and every handler on a page that looks for a
  // block's link will take it for one. A block whose caller gave it no `href` is a block whose press is an
  // ACTION, and a button is what an action is drawn with.
  // **THE PRESS IS A LINK, A BUTTON, OR NOTHING** (owner, 2026-12-05: 没有href或onclick的时候就是plain). Three
  // cases and no fourth: an `href` is a link, an `onclick` is a button, and neither is a block that is not a
  // press at all - a dialog, whose body is a form and whose action line is where the presses are. A div has no
  // role, no focus and no Enter key, which is exactly right for a surface nobody is meant to press.
  // **THE PROPS ARE OURS, SO THEY ARE READ, NOT PROBED** (2026-12-05, card e2a8): `typeof p.onclick === "function"`
  // was a capability check on our own surface - `tools/probe_gate.ts` calls that a tombstone, because the page,
  // its bundle and the daemon ship together and no deployment can answer it false. `!== undefined` is the same
  // question asked of a prop, which is a value this component was handed and not a member of a deployment.
  const pressable = p.href !== undefined && p.href !== "";
  const acts = p.onclick !== undefined;
  const a = document.createElement(pressable ? "a" : acts ? "button" : "div");
  a.className = "blockmain";
  if (!pressable && acts) a.type = "button";
  else if (pressable) a.href = p.href;
  if (acts) a.onclick = p.onclick;
  if (p.current) a.setAttribute("aria-current", "true");
  // **THE CALLER'S ROLE, WHEN THE BLOCK IS ONE OF A SET** (owner, 2026-12-02: 能给row加一个可选的role吗？): a candidate
  // in a picker is a radio, and the two attributes a radio needs are the browser's own - the component only hands
  // them over.
  if (typeof p.role === "string" && p.role !== "") a.setAttribute("role", p.role);
  if (typeof p.checked === "boolean") a.setAttribute("aria-checked", p.checked ? "true" : "false");
  // **THE HEAD IS ONE LINE: THE MARK, THE TITLE, THE WORD.** The mark is the caller's node and the component
  // decides nothing about it - a dot, a check, a word. It is a flex line with `align-items:center`, so the mark
  // sits on the title's own centre line whatever the type size is.
  const head = document.createElement("div");
  head.className = "blockhead";
  if (p.titleL) {
    const cell = document.createElement("span");
    cell.className = "blockmark";
    cell.appendChild(p.titleL);
    head.appendChild(cell);
  }
  const title = document.createElement("span");
  title.className = "name";
  if (typeof p.title === "string") title.textContent = p.title;
  else if (p.title) title.appendChild(p.title);
  // THE TITLE CARRIES THE LAST REQUEST AS ITS TOOLTIP: the name is what a person called the session, and
  // the last thing said is what tells two similarly-named rows apart. The caller passes it as last.
  if (p.last) title.title = p.last;
  head.appendChild(title);
  if (p.right) {
    const slot = document.createElement("span");
    slot.className = "blockright";
    if (typeof p.right === "string") slot.textContent = p.right;
    else slot.appendChild(p.right);
    head.appendChild(slot);
  }
  a.appendChild(head);
  // THE BODY IS THE CALLER'S: a string is drawn as the block's facts, and a node is put there as it is.
  if (p.body !== undefined && p.body !== null && p.body !== "") {
    const body = document.createElement("div");
    body.className = "blockbody";
    if (typeof p.body === "string") body.textContent = p.body;
    else body.appendChild(p.body);
    a.appendChild(body);
  }
  el.appendChild(a);
  // **THE ACTION LINE IS THE CALLER'S, AND ONLY THE CALLER'S** (owner, 2026-12-01: optional的动作行，都由caller传进去就好).
  // A block with no `acts` has no action line at all.
  if (p.acts) {
    const acts = document.createElement("div");
    acts.className = "blockacts";
    // **THE ACTION LINE KEEPS ITS OWN MENU OPEN** (2026-12-05): `client/menu.js` shuts a menu on a
    // press outside an element carrying `data-menu-keep`, and the menu a row opens is drawn inside this strip.
    acts.setAttribute("data-menu-keep", "");
    acts.appendChild(p.acts);
    el.appendChild(acts);
  }
  return el;
}

/**
 * A LIST OF BLOCKS, AS ONE COMPONENT (owner, 2026-12-02: 那不能把ul也写成一个组件吗？叫rowlist？).
 *
 * THE `li` IS THIS COMPONENT'S AND THE `div` IS THE BLOCK'S, which is why `Block` is never an `li`: a list of
 * blocks marks the container as a list, and a screen reader says how many there are.
 */
export function List(blocks) {
  const list = document.createElement("ul");
  list.className = "blocklist";
  for (let i = 0; i < blocks.length; i++) {
    const item = document.createElement("li");
    item.appendChild(blocks[i]);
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
