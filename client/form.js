/**
 * A FORM: where a press posts, and what it carries. A form's action is a URL a browser really visits, so it is
 * always stated - and `method` defaults to `post`, because a form that writes is the only kind this product has.
 *
 * NO VALIDATION UNLESS THE CALLER ASKS (`novalidate` is drawn by default): the page's own refusal is what a person
 * reads, and the browser's bubble is a second voice saying a different sentence about the same field.
 *
 * `hidden` is for the fields a person never sees, in the order they are given - a token, an id, a verb.
 */
export function Form(state) {
  const s = state || {};
  const el = document.createElement("form");
  if (s.className !== null) el.className = s.className === undefined ? "fields" : s.className;
  el.method = s.method === undefined ? "post" : s.method;
  el.action = s.action;
  if (s.validate !== true) el.setAttribute("novalidate", "");
  if (s.hidden) {
    for (const name of Object.keys(s.hidden)) el.appendChild(hiddenInput(name, s.hidden[name]));
  }
  if (s.children) {
    for (let i = 0; i < s.children.length; i++) el.appendChild(s.children[i]);
  }
  return el;
}

/** An input a person never sees. */
function hiddenInput(name, value) {
  const input = document.createElement("input");
  input.type = "hidden";
  input.name = name;
  input.value = value;
  return input;
}

/**
 * ONE FIELD: the word above the control, the control, one line under it, and the refusal under THAT - the order a
 * person reads them in. `error` is the page's own sentence about what was typed, drawn while the value stays in the
 * control, and it is announced (`aria-invalid` and `aria-describedby`) rather than only coloured.
 *
 * THE LABEL IS A `<label for>` AND NOT A PLACEHOLDER: a placeholder disappears the moment somebody types, and the
 * thing it said is the only name the field had.
 */
export function Field(state) {
  const s = state || {};
  const id = s.id === undefined ? String(s.name).replace(/_/g, "-") : s.id;
  const hintId = id + "-hint";
  const errorId = id + "-said";
  const refused = s.error !== null && s.error !== undefined;
  const described = [];
  if (s.hint !== undefined) described.push(hintId);
  if (refused) described.push(errorId);
  const row = document.createElement("div");
  row.className = "fieldrow";
  const label = document.createElement("label");
  label.setAttribute("for", id);
  label.textContent = s.label;
  row.appendChild(label);
  const input = document.createElement("input");
  input.className = "field";
  input.id = id;
  input.name = s.name;
  if (s.value !== undefined) input.value = s.value;
  if (s.type !== undefined) input.type = s.type;
  if (s.attributes) {
    for (const name of Object.keys(s.attributes)) {
      input.setAttribute(name, String(s.attributes[name]));
    }
  }
  if (refused) input.setAttribute("aria-invalid", "true");
  if (described.length > 0) input.setAttribute("aria-describedby", described.join(" "));
  row.appendChild(input);
  if (s.hint !== undefined) {
    const hint = document.createElement("p");
    hint.className = "hint";
    hint.id = hintId;
    hint.textContent = s.hint;
    row.appendChild(hint);
  }
  if (refused) {
    const said = document.createElement("p");
    said.className = "said bad";
    said.id = errorId;
    said.textContent = String(s.error);
    row.appendChild(said);
  }
  if (s.hidden) {
    for (const name of Object.keys(s.hidden)) row.appendChild(hiddenInput(name, s.hidden[name]));
  }
  if (s.children) {
    for (let i = 0; i < s.children.length; i++) row.appendChild(s.children[i]);
  }
  return row;
}
