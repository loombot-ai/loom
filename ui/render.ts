// THE THREE RENDERS BOTH SURFACES DRAW, IN ONE PLACE: the session list, a row, and the model line.
//
// THE RULE THIS FILE EXISTS TO KEEP, AND IT IS CHECKABLE: A COMPONENT TAKES WHAT A SESSION IS AND NEVER
// TAKES WHERE IT CAME FROM. Its input is the shape below - a title, a status - never a client, a fetch or a
// socket. That is not a style preference: the relay-served page reaches loomd through one sealed peer
// session, and loomd's own page reaches it by an ordinary same-origin `fetch` because it IS loomd, so the
// day one of these functions wants a transport, one of the two surfaces has to be given the other one's door.
// This module IMPORTS NOTHING, and `tests/ui_test.ts` reads this file to keep it that way.
//
// WHY THE CALLER HANDS IN ITS OWN DOCUMENT AND GETS ITS OWN ELEMENT TYPE BACK. What a render needs from a
// document is one method - make me an element - and what it hands back belongs in the caller's tree. So the
// element type is the CALLER'S (`E extends UiElement`): the client's page passes `LoomDocument` and gets
// `LoomElement` back, which is what its `appendChild` takes; a page in a test passes a fake and gets the
// fake's own node type. Nothing here names the DOM, an id, or a class that only one surface has (the CSS
// that dresses the row is in whichever sheet the build inlines - `ui/tokens.ts` for the palette).

/** The whole surface a render here touches, DECLARED rather than assumed. */
export interface UiElement {
  textContent: string;
  className: string;
  appendChild(child: UiElement): void;
}

/** The one method a render needs from a document: an element of the caller's own kind. */
export interface UiDocument<E extends UiElement> {
  createElement(tag: string): E;
}

/**
 * ONE SESSION, AS BOTH DOORS DESCRIBE ONE. Three fields, all optional, because the smaller page draws a
 * session out of `GET /sessions` and that route's projection is a superset of this: a shape that asked for
 * more would be a shape one of the two callers could not answer.
 */
export interface Session {
  readonly id?: string;
  readonly title?: string;
  readonly status?: string;
}

/**
 * WHAT A NEW SESSION WILL RUN ON, as `GET /provider` answers it: whether a model is configured at all, the
 * name to fall back on, and the spec a session would actually be built with.
 */
export interface ModelState {
  readonly configured?: boolean;
  readonly label?: string | null;
  readonly running?: { readonly spec?: string } | null;
}

/**
 * ONE ROW: the session's own name, and its status beside it when it has one.
 *
 * The name falls back from `title` to `id` and then to the empty string. The last fallback is a DECLARATION
 * of what this interface promises - `textContent` is a string - and it is the one place this module differs
 * from the line it was extracted from: the page used to assign `title || id` straight to `textContent`, and a
 * session with NEITHER drew the literal text `undefined`, because that is what the DOM's own coercion does
 * with it. Nothing in loomd's projection produces such a row, and drawing nothing is the honest answer if one
 * ever appears.
 */
export function sessionRow<E extends UiElement>(doc: UiDocument<E>, session: Session): E {
  const row = doc.createElement("li");
  row.textContent = session.title || session.id || "";
  if (session.status) {
    const meta = doc.createElement("span");
    meta.className = "status";
    meta.textContent = session.status;
    row.appendChild(meta);
  }
  return row;
}

/**
 * THE LIST, DRAWN FROM THE SNAPSHOT AND NOTHING ELSE: the rows in the order the answer gave them, replacing
 * whatever was there. It returns HOW MANY ROWS IT DREW, because the one thing a caller does with that number
 * is its own - "no sessions yet" is an element with an id, and an id belongs to the page that owns the
 * document, never to this module.
 *
 * ANYTHING THAT IS NOT A LIST OF ROWS DRAWS NOTHING, which is the same tolerance the page had: the list is a
 * bare array on the wire today, and an answer that is not one is not a reason to leave the previous
 * snapshot's rows on the screen.
 */
export function drawSessions<E extends UiElement>(
  doc: UiDocument<E>,
  list: UiElement,
  sessions: readonly Session[],
): number {
  list.textContent = "";
  const rows: readonly Session[] = Array.isArray(sessions) ? sessions : [];
  for (const session of rows) list.appendChild(sessionRow(doc, session));
  return rows.length;
}

/**
 * THE MODEL LINE: one sentence about what a new session would run on, or NULL when there is nothing to say
 * about it yet.
 *
 * Null is the whole of what this function decides beyond the sentence: the page had two ways of saying
 * nothing (an answer that has not arrived, and a provider it draws nothing for), and an id and a `hidden`
 * flag are the page's own business.
 */
export function modelLine(provider: ModelState | null | undefined): string | null {
  if (provider === null || provider === undefined) return null;
  if (provider.configured !== true) return "no model is configured on this machine yet.";
  const spec = provider.running === null || provider.running === undefined
    ? ""
    : provider.running.spec;
  return "new sessions use " + (spec || provider.label || "an unnamed model");
}
