/**
 * THE STATUS ROW: ONE OWNER FOR THE WORD AND THE EXPLANATION UNDER IT.
 *
 * **WHY THIS IS A COMPONENT** (2026-12-18, after five deploys on one row). `#status` had no owner. `sayLink` wrote
 * its `textContent`, `drawWord` wrote it again on every state frame, `applyStatusTitle` wrote a `title` attribute
 * nobody could see on a phone, the card that was supposed to explain it was a child of the element those
 * `textContent` assignments kept emptying, and the dotted hint that says "there is more here" was drawn
 * unconditionally - under `thinking`, where there is nothing to explain. Every fix was right and the row was still
 * wrong, because no single place knew what the row IS.
 *
 * **SO IT TAKES STATE, NOT RESULTS.** A caller says what the row currently is - the word, its colour, the
 * explanation - and everything a person can see is derived here:
 *
 *   - the hint is drawn only when there is an explanation (`data-has-detail`);
 *   - the card opens UPWARD or DOWNWARD depending on the room above the row, measured at open time;
 *   - the card is a SIBLING of the word, because `setWord` assigns `textContent` and that removes every child.
 *
 * A caller cannot reach into the element and take the card away, and cannot leave a hint under a word that has
 * nothing to say.
 */

/** How close to the top of the window the card may come before it opens downward instead. */
const EDGE = 8;

/**
 * @param word the element that carries the word
 * @param card the element that carries the explanation (a sibling, in the markup)
 */
export function createStatusRow(word, card) {
  const shown = { text: null, cls: null, detail: null };
  let open = false;

  /** Everything visible, derived from the state that was last set. */
  function render() {
    if (shown.text !== null && word.textContent !== shown.text) word.textContent = shown.text;
    if (shown.cls !== null && word.className !== shown.cls) word.className = shown.cls;
    if (shown.detail !== null && card.textContent !== shown.detail) card.textContent = shown.detail;
    // THE HINT FOLLOWS THE EXPLANATION, and nothing else sets it.
    const has = (shown.detail || "") !== "";
    if (has) card.setAttribute("data-has-detail", "");
    else card.removeAttribute("data-has-detail");
  }

  /**
   * WHICH WAY THE CARD OPENS, measured when it is shown: the room above the row decides. It is a measurement
   * rather than a stylesheet rule because the row sits at the bottom of the window and the card is four times its
   * height - a fixed `bottom: 100%` put the card above the top of the window (measured: top -78 on a row at y=702).
   */
  function place() {
    const row = word.parentElement || word;
    const room = row.getBoundingClientRect().top;
    const height = card.getBoundingClientRect().height || 0;
    if (room > height + EDGE) {
      card.style.top = "";
      card.style.bottom = "calc(100% + 6px)";
    } else {
      card.style.bottom = "";
      card.style.top = "calc(100% + 6px)";
    }
  }

  function onShow() {
    if (!open) return;
    place();
  }

  // THE TWO WAYS A PERSON OPENS IT: a hover with a mouse, a focus with a finger or a keyboard.
  word.addEventListener("focus", () => {
    open = true;
    // The card is displayed by the stylesheet's `:focus-within` rule; this runs after that, so its height is real.
    requestAnimationFrame(onShow);
  });
  word.addEventListener("blur", () => {
    open = false;
  });
  word.addEventListener("mouseenter", () => {
    open = true;
    requestAnimationFrame(onShow);
  });
  word.addEventListener("mouseleave", () => {
    open = false;
  });

  return {
    /** The word, its colour, and the explanation - all of it, every time. */
    set(next) {
      if (next.word !== undefined) shown.text = next.word;
      if (next.cls !== undefined) shown.cls = next.cls;
      if (next.detail !== undefined) shown.detail = next.detail;
      render();
    },
  };
}
