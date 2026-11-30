// THE PAGE'S ONE CARD - the dialog that asks before something is taken away, or takes a value before it is saved.
//
// LIFTED OUT OF `client/panel.js` (owner, 2026-11-29: `面板的组件用到其他页面上`). What stays there is the STATE
// MACHINE - which mode the card is in, what it says, what pressing `cancel` and the action does - because that is
// the panel's own. What moves here is the SHAPE, which is the page's: the same cover, the same card, the same two
// controls, wherever a card is drawn.
//
// THE TWO CONTROLS ARE THE VOCABULARY'S PAIR: `cancel` is a WORD (`.rowaction`) and the action is the page's one
// BOX (`.commit`, red when the press takes something away). Built here rather than once per mode: a button whose
// word changes is one button, and three pairs of them was a way of keeping a handler off a screen nobody could
// press.

/**
 * THE CARD'S SHELL, with no behaviour: an object the caller fills. `onCancel` and `onAct` are the caller's, so a
 * page that is not the panel decides what the two controls do.
 *
 * THE BACKDROP IS NOT A WAY OUT, and this is where that is decided: THERE IS NO HANDLER ON THE SCRIM. A press
 * outside the card was a cancel in every mode, and on a phone the keyboard covers the lower half of the card, so a
 * stray tap on the dimmed band discarded what had been typed (the owner lost a value he was writing, 2026-11-29).
 * Cancelling is `cancel` on the card and Escape on a keyboard; the scrim is the dim and nothing else.
 */
export function card(state) {
  const cover = document.createElement("div");
  cover.className = "dialogcover";
  cover.setAttribute("id", state.id || "dialog");
  cover.hidden = true;
  const scrim = document.createElement("div");
  scrim.className = "dialogscrim";
  const card = document.createElement("div");
  card.className = "dialogcard";
  // ANNOUNCED AS A DIALOG, AND NAMED BY ITS OWN TITLE: a reader that hears "dialog" and nothing else cannot say
  // what it is asking for. The title is an element rather than an aria-label because it is READ too.
  card.setAttribute("role", "dialog");
  card.setAttribute("aria-modal", "true");
  card.setAttribute("aria-labelledby", "dialogtitle");
  const title = document.createElement("p");
  title.className = "dialogtitle";
  title.setAttribute("id", "dialogtitle");
  const body = document.createElement("div");
  body.className = "dialogbody";
  body.setAttribute("id", "dialogbody");
  const acts = document.createElement("div");
  acts.className = "dialogacts";
  acts.setAttribute("id", "dialogacts");
  const no = document.createElement("button");
  no.type = "button";
  no.className = "rowaction";
  no.setAttribute("id", "dialogcancel");
  no.textContent = "cancel";
  no.onclick = function () {
    state.onCancel();
  };
  const go = document.createElement("button");
  go.type = "button";
  go.className = "commit";
  go.setAttribute("id", "dialogaction");
  go.onclick = function () {
    state.onAct();
  };
  acts.appendChild(no);
  acts.appendChild(go);
  card.appendChild(title);
  card.appendChild(body);
  card.appendChild(acts);
  cover.appendChild(scrim);
  cover.appendChild(card);
  return {
    cover: cover,
    scrim: scrim,
    card: card,
    title: title,
    body: body,
    acts: acts,
    no: no,
    go: go,
  };
}
