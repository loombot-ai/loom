/**
 * WHAT A PRESS LEFT BEHIND, ANNOUNCED (`role="status"`): a refusal, or the line a press that worked leaves. It is
 * a component rather than a paragraph each page writes, because a page that writes its own paragraph is a line a
 * screen reader is never told about.
 */
export function Said(state) {
  const s = state || {};
  const el = document.createElement("p");
  el.className = s.tone === "bad" ? "said bad" : "said";
  el.setAttribute("role", "status");
  el.textContent = s.children || "";
  return el;
}

/**
 * A SHORT LIST OF NAMED FACTS - a label and its value, one per line. `under` is the line beneath a value that needs
 * one (what cannot be changed about it, when it was set).
 */
export function Facts(state) {
  const s = state || {};
  const box = document.createElement("div");
  box.className = "names";
  const rows = s.rows || [];
  for (let i = 0; i < rows.length; i++) {
    const row = document.createElement("div");
    row.className = "fact";
    const name = document.createElement("span");
    name.className = "fact-name";
    name.textContent = rows[i].label;
    const value = document.createElement("span");
    value.className = "fact-value";
    if (typeof rows[i].value === "string") value.textContent = rows[i].value;
    else value.appendChild(rows[i].value);
    row.appendChild(name);
    row.appendChild(value);
    if (rows[i].under) {
      if (typeof rows[i].under === "string") {
        const under = document.createElement("span");
        under.textContent = rows[i].under;
        row.appendChild(under);
      } else row.appendChild(rows[i].under);
    }
    box.appendChild(row);
  }
  return box;
}
