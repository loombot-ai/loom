// THE PAGE'S ONE DIALOG, AND THE PRESSES THAT ASK IN IT (2026-12-05).
//
// **THIS FILE REPLACES THREE** (`src/confirm.ts`, `src/confirm_page.js`, `src/menu_page.js`), each of which
// was a script no document loaded. What they had in common is what this file is: a press that ends something
// asks first, and the asking is the panel's own card (`client/card.js` `card()`), handed here as
// `globalThis.__loomCard` by `src/traces_page.js` - the module that already imports it.
//
// ONE DIALOG PER PAGE, RE-POINTED AT EACH PRESS: the account page can hold a trash per run and one
// `sign out everywhere`, and building a card per row would be markup for questions nobody asks. The sentence
// and the press's name are read OFF THE ELEMENT THAT WAS PRESSED (`data-said` and its own text), so there is
// one copy of each sentence in the document - the section's own.
//
// THE FORM IS THE ACT. The card's action SUBMITS the form the press belongs to - a real POST to the real
// route - so the act is one request with one address, and the card is only the question.

// deno-lint-ignore-file no-var
/** The id the page's one card carries. */
var ID = "page-ask";

/** The card, built on the first press and kept. */
var built = null;

/** The form the press that opened the card belongs to. */
var asking = null;

/**
 * THE CARD, BUILT ONCE. `card()` answers the cover, the title, the body and the two controls; what is left is
 * this page's own - what the two controls DO, and the sentence.
 */
function build() {
  if (built !== null) return built;
  var make = globalThis.__loomCard;
  if (typeof make !== "function") return null;
  built = make({
    id: ID,
    onCancel: function () {
      close();
    },
    onAct: function () {
      // THE ACT IS THE FORM'S OWN SUBMIT, so the browser does what it would have done without this file:
      // one POST, one address, and the page the Worker answers.
      var form = asking;
      close();
      if (form !== null) form.submit();
    },
  });
  document.body.appendChild(built.cover);
  return built;
}

/** What the card says, and the word on its action. */
function fill(press) {
  var said = press.getAttribute("data-said") || "";
  built.title.textContent = press.getAttribute("data-ask") || "Are you sure?";
  built.body.textContent = said;
  built.go.textContent = press.getAttribute("data-act") || press.textContent.trim();
  // **THE ACTION WEARS THE PRESS INK** (2026-12-05, card d4b7): a press that takes something away carries
  // `data-danger`, and the card's action is that press - so it is the same red. A safe press clears it, because
  // the card is one card re-pointed at each press.
  built.go.className = press.getAttribute("data-danger") === "true" ? "commit danger" : "commit";
}

function close() {
  if (built !== null) built.cover.hidden = true;
  asking = null;
}

/** THE PRESS THAT ASKS: any element carrying `data-ask`, inside the form it will submit. */
document.addEventListener("click", function (event) {
  // **NO `typeof` GUARD ON `closest`** (2026-12-05): a press's target is an element, and an element always has
  // it. A guard here is a branch no press reaches, which `tools/probe_gate.ts` refuses - and it refused this
  // line the first time it was written.
  var target = event.target;
  if (target === null) return;
  var press = target.closest("[data-ask]");
  if (press === null) return;
  var form = press.closest("form");
  if (form === null) return;
  var card = build();
  // NO CARD IN THIS BROWSER: THE FORM IS A FORM, and the press posts as it would have.
  if (card === null) return;
  event.preventDefault();
  asking = form;
  fill(press);
  card.cover.hidden = false;
  card.no.focus();
});

// AND A PRESS OUTSIDE THE CARD IS THE WAY OUT, which is what a person expects of a cover.
document.addEventListener("click", function (event) {
  if (built === null || built.cover.hidden) return;
  if (event.target === built.scrim) close();
});

document.addEventListener("keydown", function (event) {
  if (event.key === "Escape" && built !== null && !built.cover.hidden) close();
});
