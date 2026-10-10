// THE PART OF THE BROWSER THIS PAGE USES, DECLARED RATHER THAN ASSUMED.
//
// This project compiles with Deno's library and no DOM, so `document` is not a name here - and that is the
// useful version of the problem rather than an obstacle. What is below is the WHOLE surface the phone page
// touches: eleven methods and eight properties. A fake that satisfies it is fifty lines
// (`tests/relay_peer_page_test.ts` is one), and a page that starts using a twelfth stops compiling instead of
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
  /** A form field's text, which is the one value this page reads. */
  readonly value?: string;
  /** An anchor's own target attribute, so `_blank` can be left to the browser. */
  readonly target?: string;
  /**
   * The data-* attributes, which this page writes exactly one of: which write of the document this is
   * (see `loadPanel`), so the written page can tell a shell rewrite from the browser loading it again.
   * OPTIONAL, because the document this runs against in the tests is a fake with no such thing.
   */
  dataset?: Record<string, string>;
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
