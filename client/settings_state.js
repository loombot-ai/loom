// THE SETTINGS PAGE'S OWN STATE, IN ONE OBJECT AND BEHIND ONE DOOR (2026-12-05, card 4cd0).
//
// `client/panel.js` held the settings page's state as twenty-odd module-level `var`s beside the panel's own -
// the provider form's draft, the model picker, the sensitive values, the devices and the consent switch - and
// nothing said which of them the panel's rows could read. They are here now, in the same shape the card's
// state already has (`client/panel.js` `dlg` / `dialogSet`): ONE object, ONE setter, and a reader is a plain
// property read (`settingsState.provName`).
//
// **A PATCH IS MERGED, NOT REPLACED**, exactly as `dialogSet`'s is: a caller that only flips `provFormOpen`
// says `{ provFormOpen: true }` and nothing else moves.
//
// **IT DOES NOT PAINT, AND THAT IS THE DIFFERENCE FROM `dialogSet`.** None of this is something the screen
// shows by itself: `provState` is the last ANSWER (the drawing reads it and draws), `provName` is which entry
// a save addresses, `piiSeen` is the list the last read answered. A paint owed by a write here would be a
// paint nobody asked for, so each section still draws itself where it always did.
//
// WHAT IS NOT HERE, deliberately: the ELEMENT HANDLES (`provButton`, `consentBox`, ...). A handle is the page's
// wiring rather than its state - it is read once at load and never written - and moving a live DOM node into a
// state object would make the object a second place the page is built.
//
// THE TWO DOORS THE PANEL OPENS (`devWhenOpen`, `consentWhenOpen`) ARE HERE AND ARE READ BY `client/panel.js`:
// `settingsOpenNow` calls them when the page comes up, which is the one thing outside this page's sections that
// ever touches this state. That is why they are properties of an imported object rather than private names.

/** The state, with every field at the value the panel's own `var`s started at. */
export const settingsState = {
  // ---- THE PROVIDER FORM ------------------------------------------------------------------------------
  /** The last answer `GET /apis/provider` gave, or null before the first one arrives. */
  provState: null,
  /** The protocol the form would POST: held here because the buttons are rebuilt on every draw. */
  provProtocol: null,
  /** The entry a save addresses, or null for a NEW one. */
  provName: null,
  /** Whether the form is up. Closed on arrival; opened by 'add model' or a row's own 'edit'. */
  provFormOpen: false,
  /** Whether a person has already put the empty machine's card away. */
  provEmptyDismissed: false,
  /** Which editor opening this is: an answer whose number has moved on is dropped rather than drawn. */
  provCheckTick: 0,
  /** The entry the last save wrote, so the list can mark it on the one draw that follows. */
  provJustSaved: null,
  /** Which fields a person has touched, so a redraw does not overwrite a draft. */
  provTouched: {},
  /** The services the protocol in force offers, as data: the menu draws from this. */
  provServices: [],
  /** Which row of the menu is highlighted, as an index into what is drawn; -1 is 'nothing'. */
  provMenuAt: -1,
  /** The last answer `GET /apis/provider/codex` gave, or null before the first one arrives. */
  provCodex: null,
  /** The sign-in block's re-read timer, and how many times it has fired. */
  provCodexTimer: 0,
  provCodexTicks: 0,

  // ---- THE SENSITIVE VALUES ---------------------------------------------------------------------------
  /** The rows the last read answered, as data: `piiDraw` draws from this. */
  piiSeen: [],
  /** The value being edited, or null for a NEW one. */
  piiEditFrom: null,

  // ---- THE DEVICES AND THE CONSENT SWITCH -------------------------------------------------------------
  /** The device list's door: null on the relay build, `devRefresh` on the machine. */
  devWhenOpen: null,
  /** The consent switch's door, called when the page comes up. */
  consentWhenOpen: null,
};

/** THE ONE DOOR: patch it, and every field the patch names is merged in. Nothing is painted (see the head). */
export function settingsSet(patch) {
  for (const k in patch) {
    if (Object.prototype.hasOwnProperty.call(patch, k)) settingsState[k] = patch[k];
  }
}
