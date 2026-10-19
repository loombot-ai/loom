// THE PART OF THE BROWSER THIS PAGE USES, DECLARED RATHER THAN ASSUMED.
//
// This project compiles with Deno's library and no DOM, so `document` is not a name here - and that is the
// useful version of the problem rather than an obstacle. What is below is the WHOLE surface the phone page
// touches: eleven methods and eight properties. A fake that satisfies it is fifty lines
// (`tests/relay_peer_page_test.ts` was one, until it went with the phone page on 2026-10-19), and a page that
// starts using a twelfth stops compiling instead of
// quietly depending on a browser nobody tested it in.
//
// The names are deliberately not the DOM's (`LoomElement`, not `HTMLElement`): this is not a partial copy of
// the DOM to be confused with the real one, it is the contract this page has with whatever document it is
// handed - which in the tests is not a browser at all.
export interface LoomEvent {
  readonly target: LoomElement | null;
  /** True when the page's own handler already claimed the click: a link it turned into something else. */
  readonly defaultPrevented?: boolean;
  preventDefault(): void;
}

export interface LoomElement {
  id: string;
  className: string;
  textContent: string;
  hidden: boolean;
  /**
   * A form field's text. The phone READS one; the client's page reads one and CLEARS it - a box that keeps what
   * was just sent is a box that invites sending it twice - so it is writable.
   */
  value?: string;
  /**
   * A button's own state. The client's page has ONE action and the screen says whether it is allowed - by the
   * credential this browser holds and by nothing the relay said - so the button is part of what it draws.
   */
  disabled?: boolean;
  /** An anchor's own target attribute, so `_blank` can be left to the browser. */
  readonly target?: string;
  /**
   * The data-* attributes. They are the shell's OWN evidence (`loadPanel`: how many pages it has shown,
   * and how many times the address moved without it), written on the SHELL's document and never on a
   * page's: every page this shell shows is a new document, so no page of loomd's is ever written over.
   * OPTIONAL, because the document this runs against in the tests is a fake with no such thing.
   */
  dataset?: Record<string, string>;
  /**
   * A FRAME'S ADDRESS, and the whole of what this page does to a frame: set it and the frame IS that page
   * (`relay/peer/main.ts`, `showFrame`). Only a frame element has one, and setting it is a NAVIGATION -
   * a new document in the frame, which is what a switch is.
   */
  src?: string;
  /**
   * THE WINDOW INSIDE A SAME-ORIGIN FRAME, from which this page reads exactly one thing: the address the
   * frame LANDED on, which is not always the one it was sent to - a redirect, a link inside the page, Back
   * (`frameWhere`). A frame of another origin has one this page may not read, which the caller catches.
   */
  contentWindow?: { readonly location: LoomLocation } | null;
  addEventListener(type: string, handler: (event: LoomEvent) => void): void;
  focus(): void;
  appendChild(child: LoomElement): void;
  getAttribute(name: string): string | null;
  closest(selector: string): LoomElement | null;
}

export interface LoomDocument {
  readonly body: LoomElement;
  getElementById(id: string): LoomElement | null;
  createElement(tag: string): LoomElement;
  addEventListener(type: string, handler: (event: LoomEvent) => void): void;
  /** The three that make the hand-off possible: replace the document, keep the realm. */
  open(): void;
  write(html: string): void;
  close(): void;
}

export interface LoomLocation {
  readonly href: string;
  readonly origin: string;
  readonly pathname: string;
  readonly search: string;
}

export interface LoomStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}
