// The fake DOM the web tests drive the REAL page script with, and the helpers they read it through.
//
// Not a browser: the property at issue is whether the node a selection anchors to is the same object
// after an update, and that is decided by the renderer, not by the browser. `new Function` runs the real
// page script, so this cannot drift from what is shipped the way a transcribed copy would.
//
// SPLIT 2026-10-10 (board t20261009-223009-ad45): this was lines 1053-1631 of
// `loombot_disk_history_and_push_test.ts` — the harness, 600 lines of it — plus the twelve helpers that
// were scattered among its web tests (`byTag`, `press`, `renderMd`, `textOf`, `mdShape`, `buttonIn`,
// `settled`, `pasteFiles`, `openMenu`, `panelRowEl`, `byClass`, `renderAs`, `mdHtml`). Every web test
// file imports this one; nothing here imports the registry fixture.
// THE BYTES OF THE LIBRARY THE PAGE IS SERVED BESIDE, for the one test that has to take them away again: the
// page's script uses the name `katex` and no longer declares it, and `noKatex` below leaves that name
// declared by nothing -- which is the page a browser is in when that file does not arrive.
import { KATEX_JS } from "../../loombot/web_katex_js.ts";
import { SESSION_JS, withoutImports } from ".././page_script.ts";
import { assert } from "@std/assert";

/**
 * THE GUARD'S OWN 401, WORD FOR WORD (`loombot/auth.ts` `unauthorized`). Every request a browser makes with a
 * cookie that is not live gets this and never reaches a route — which is the whole reason a 401 is not an
 * answer about a session, and the reason a test has to be able to produce one (card t20261106-181205-staletab).
 */
const GUARD_401 =
  "401 unauthorized\n\nOpen /pairing in a browser and type the six-digit code loombot printed in its\nterminal.\n";

// ---- the client renderer, against a DOM small enough to assert node IDENTITY on ----
//
// Not a browser: the property at issue is whether the node a selection anchors to is the same object
// after an update, and that is decided by the renderer, not by the browser. `new Function` runs the real
// page script, so this cannot drift from what is shipped the way a transcribed copy would.

/**
 * THE APP PANEL'S DOCUMENT. An iframe is a separate document, which is the whole reason the page needs a
 * second dismiss path: a pointer down inside the frame is dispatched in THERE and never reaches the parent's
 * window. `fire` drives the listeners the page registered in there, as the app's own click would.
 */
export class Doc {
  listeners: { type: string; fn: (e: unknown) => void; capture?: boolean }[] = [];
  addEventListener(type: string, fn: (e: unknown) => void, capture?: boolean): void {
    this.listeners.push({ type, fn, capture });
  }
  fire(type: string, e: unknown): void {
    for (const l of this.listeners) if (l.type === type) l.fn(e);
  }
}

export class El {
  /** Real elements know what they ARE, and the markdown renderer's whole output is a choice of tag — a fake
   * that forgets it can only be asserted on by text, which is how a table and a paragraph look identical. */
  tag: string;
  /** A REAL ELEMENT ALWAYS HAS ONE, and the page sets it (`probePanel.id`) where a test reads it back. */
  id = "";
  constructor(tag = "") {
    this.tag = tag.toLowerCase();
  }
  /**
   * Set as plain properties by the page (`a.href = ...`), read back through the DOM accessor.
   *
   * Indexed rather than cast: the page assigns whatever a real element would carry, and an index signature
   * says that truthfully instead of switching the type checker off for the line.
   */
  getAttribute(name: string): string | null {
    return (this as unknown as Record<string, string | undefined>)[name] ?? null;
  }
  children: El[] = [];
  className = "";
  /**
   * THE CLASS LIST, WHICH A REAL ELEMENT ALWAYS HAS, and which the panel now reads and writes:
   * `closesDrawer` marks the link a reader just pressed and the settings sheet's shut takes the mark
   * back off the door (client/panel.js). Backed by `className` so the two cannot disagree, as in a DOM.
   */
  get classList() {
    const read = (): string[] => this.className.split(/\s+/).filter((c) => c !== "");
    return {
      contains: (c: string): boolean => read().includes(c),
      add: (...cs: string[]): void => {
        const cur = read();
        for (const c of cs) if (!cur.includes(c)) cur.push(c);
        this.className = cur.join(" ");
      },
      remove: (...cs: string[]): void => {
        this.className = read().filter((c) => !cs.includes(c)).join(" ");
      },
      toggle: (c: string, on?: boolean): void => {
        const cur = read().filter((x) => x !== c);
        this.className = (on ?? !read().includes(c)) ? [...cur, c].join(" ") : cur.join(" ");
      },
    };
  }
  /** A REAL TOOLTIP, which the page sets on a thumbnail, on the status row and on a stalled card cell.
   * Every one of those is a property assignment a real element accepts, and a fake without it throws. */
  title = "";
  /** A real element's `data-*` map, which the panel writes (`document.body.dataset.view`) and reads back. */
  dataset: Record<string, string> = {};
  /** Real elements have one, and the page now registers on them (the composer form's submit refusal,
   * the gap probe's focus and input). Recorded rather than dropped, so a test can fire what the page
   * registered -- and so a registration on a fake element is a test's move, not a thrown TypeError. */
  elListeners: [string, (e: unknown) => void][] = [];
  addEventListener(type: string, fn: (e: unknown) => void): void {
    this.elListeners.push([type, fn]);
  }
  /**
   * THE FRAME'S URL, WITH A WRITE LOG. The page loads a frame by ASSIGNING this, and Chrome was measured to
   * run that load on EVERY assignment -- even of the string the attribute already holds (2026-10-09, the
   * sandbox this page ships). So "did the panel load it again" is NOT readable from the value: an assignment
   * to the same URL leaves `src` exactly as it was, which is precisely the case the app panel turns on
   * (openApp re-points a frame that walked away at the URL it still holds). `srcWrites` is what the value
   * cannot say, and it is empty until the page assigns one.
   */
  #src = "";
  get src(): string {
    return this.#src;
  }
  set src(v: string) {
    this.#src = v;
    this.srcWrites.push(v);
  }
  srcWrites: string[] = [];
  /**
   * An iframe with no src has an about:blank document and a cross-origin one has none to give: the fake
   * starts NULL, and it STAYS null — the page does not read it. It is kept because the
   * guard's absence is what a test asserts: nothing in the frame's document may have a listener on it.
   */
  contentDocument: Doc | null = null;
  /**
   * AND THE FRAME'S WINDOW, which is what a message from the app is validated against (`e.source`). A
   * cross-origin frame has one of these and no document, which is exactly the case the message path is for.
   */
  contentWindow: unknown = null;
  disabled = false;
  value = "";
  #text = "";
  get textContent(): string {
    return this.#text;
  }
  set textContent(v: string) {
    this.#text = String(v);
    this.children.length = 0;
  }
  /** The text is an accessor, which JSON skips: a test that searches a serialised subtree reads it here. */
  toJSON(): object {
    const { parentNode: _up, ...own } = this;
    return { ...own, textContent: this.#text };
  }
  /** Itself or any descendant, which is what a real `Node.contains` answers. The app menu's
   * click-anywhere-else dismiss asks it of both the button and the menu. */
  contains(other: unknown): boolean {
    if (other === this) return true;
    for (const c of this.children) if (c.contains(other)) return true;
    return false;
  }
  /** Set by every insertion, because the page walks UP from a node (a dismiss, a row's action strip). */
  parentNode: El | null = null;
  appendChild(c: El): El {
    this.children.push(c);
    c.parentNode = this;
    return c;
  }
  append(...nodes: El[]): void {
    for (const n of nodes) this.appendChild(n);
  }
  replaceChild(nu: El, old: El): El {
    this.children[this.children.indexOf(old)] = nu;
    nu.parentNode = this;
    old.parentNode = null;
    return old;
  }
  removeChild(c: El): El {
    this.children.splice(this.children.indexOf(c), 1);
    c.parentNode = null;
    return c;
  }
  /**
   * REORDERING, because the order IS the subject of a patch: `client/panel.js` `panelReconcile` moves a node
   * with `insertBefore` and a fake without it would fail for not being a DOM rather than for being wrong.
   * `insertBefore(node, null)` appends, which is what a browser does with a null reference node.
   */
  insertBefore(c: El, ref: El | null): El {
    const at = ref === null ? -1 : this.children.indexOf(ref);
    this.children.splice(at < 0 ? this.children.length : at, 0, c);
    c.parentNode = this;
    return c;
  }
  /** Real elements have one, and the page's autoGrow writes to it. A fake missing a property the DOM
   * always has is a fake that fails for the wrong reason. */
  style: Record<string, string> = {};
  /** The agent count is shown and hidden through this DOM property, which a real element always has. */
  hidden = false;
  /** Called by the agent count's Escape handler; counted, like focus(), rather than modelled. */
  blurCalls = 0;
  blur(): void {
    this.blurCalls++;
    if (focusedEl === this) focusedEl = null;
  }
  /**
   * THE CARET. A real text control always has one, and the page's kill keys (Ctrl-W, Ctrl-U) read it — so a
   * fake without it would make them throw, which is the same 'fails for the wrong reason' as above. 0/0 is
   * what a freshly created empty textarea reports.
   */
  selectionStart = 0;
  selectionEnd = 0;
  /**
   * The page uses `setRangeText` and not `value = ...`, because it keeps the browser's native undo stack.
   *
   * Only `selectionMode: "end"` is implemented, which is the one the page passes; anything else THROWS
   * rather than quietly doing the wrong thing, so a future edit hears about it here instead of in a browser.
   * (The DOM's own default is "preserve", so silently treating every mode as "end" would be a lie.)
   */
  setRangeText(replacement: string, start: number, end: number, mode: string): void {
    if (mode !== "end") {
      throw new Error("fake setRangeText: only selectionMode 'end' is implemented");
    }
    this.value = this.value.slice(0, start) + replacement + this.value.slice(end);
    this.selectionStart = this.selectionEnd = start + replacement.length;
  }
  /** Assigned by the page (`inp.onkeydown = ...`) and called by the tests: driving the REAL handler is the
   * only way to assert on a key chord at all. */
  onkeydown?: (e: KeyEv) => void;

  /** The page clears the frame with removeAttribute when an app disappears, so the fake needs the verb a
   * real element has — otherwise that branch throws instead of being exercised. Generic, and paired with
   * getAttribute above: both go through the plain property the page assigns, so "set it then remove it"
   * behaves as the DOM does. */
  removeAttribute(name: string): void {
    if (name === "src") this.src = "";
    else delete (this as unknown as Record<string, unknown>)[name];
  }
  /** The page marks the tab on screen with aria-current through this. Stored as the same plain property
   * getAttribute reads and removeAttribute deletes, so set, read and remove agree as they do in a DOM. */
  setAttribute(name: string, value: string): void {
    (this as unknown as Record<string, string>)[name] = String(value);
  }
  /** Assigned by the page for the tab strip and the fold button, and CALLED by the tests: a click is only
   * testable by driving the page's own handler. */
  onclick?: (e: ClickEv) => void;
  /**
   * The picture's load failure, assigned by the page on a transcript image and CALLED by the tests.
   *
   * A browser fires this for a 404, and a 404 is now a real state: a picture is fetched by reference, so the
   * bytes can be gone under a page (card t20261023-035736-5d77). Without this property the page's
   * `img.onerror = ...` is not observable here and the sentence it draws could not be tested at all.
   */
  onerror?: () => void;
  /** The frame's load, which is when its document EXISTS from: the hook the page attaches the app-panel
   * dismiss on, because every navigation replaces that document. */
  onload?: () => void;

  /** Assigned by the page to the open-in-a-tab anchor, which cancels mousedown so the click does not take
   * focus off the composer. Only a fake that carries the property can show that it is wired at all. */
  onmousedown?: (e: { preventDefault: () => void }) => void;

  /** Assigned by the page to the input box (autoGrow, and saving the draft). Typing is what a test
   * simulates by setting `value` and calling this, exactly as a browser would. */
  oninput?: () => void;

  /**
   * FOCUS, RECORDED RATHER THAN MODELLED. There is no focus RING and no key routing, and pretending to have
   * them would be the fiction; what IS assertable is whether the page ever ASKED for the caret, and for the
   * app panel the answer has to be never — a reveal that mounted an app and stole focus would eat the next
   * thing typed into the composer. Every call lands in `focusCalls`, which `runPage` hands back.
   *
   * IT ALSO OWNS THE CARET (`focusedEl`, which the fake document answers as `activeElement`), because a
   * browser BLURS a control the moment it is disabled: the page asks "was the caret in the box?" before it
   * disables it, to know whether to put it back (2026-10-22, `setComposerBusy`). Without that, the branch
   * is unreachable here and a test asserting "the caret came back" asserts nothing.
   */
  focus(): void {
    focusCalls.push(this);
    focusedEl = this;
  }
  /** A text control's select-all, which the page asks for after focus; nothing here draws a selection. */
  select(): void {}

  get lastChild(): El {
    return this.children[this.children.length - 1];
  }
  /**
   * THE FIRST CHILD AND THE CHILD LIST, which only the math path needs: KaTeX's output is parsed into an
   * inert document and its children are then MOVED onto a node of this one, so the page walks them. Null
   * for an empty node, as a DOM answers.
   */
  get firstChild(): El | null {
    return this.children[0] ?? null;
  }
  get childNodes(): El[] {
    return this.children;
  }
}

/** A text node: the tag is the one a real node carries for one. */
function textEl(t: string): El {
  const e = new El("#text");
  e.textContent = t;
  return e;
}

/** The five entities KaTeX's own escaper writes, plus a numeric reference of either radix. */
const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', nbsp: "\u00a0" };

function decodeEntities(s: string): string {
  return s.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (_all, name: string) => {
    if (name.startsWith("#")) {
      const hex = name[1] === "x" || name[1] === "X";
      return String.fromCodePoint(parseInt(name.slice(hex ? 2 : 1), hex ? 16 : 10));
    }
    const v = ENTITIES[name];
    if (v === undefined) throw new Error("the fake DOMParser has no entity &" + name + ";");
    return v;
  });
}

/**
 * A MINIATURE DOMParser, for the one thing this page parses with one: KATEX'S OUTPUT, which is
 * machine-generated markup of a single shape -- elements, double-quoted attributes, escaped text -- with
 * no comments, no doctype, no implied end tags and no error recovery. It THROWS on anything else rather
 * than guessing, so a page that starts handing it something new says so HERE instead of drawing a
 * mystery.
 *
 * WHAT A TEST THROUGH THIS PROVES is the PAGE's half: which nodes the page builds out of KaTeX's string,
 * and that the string is markup the page is allowed to parse at all. A browser's own HTML parsing is not
 * the behaviour under test and nothing here stands in for it.
 *
 * The page MOVES the parsed children onto its own node, so the input is read once.
 */
export class FakeDOMParser {
  parseFromString(html: string, type: string): { body: El } {
    if (type !== "text/html") throw new Error("the fake DOMParser reads text/html only");
    const body = new El("body");
    const stack: El[] = [body];
    const token = /<(\/?)([a-zA-Z][\w:.-]*)((?:\s+[\w:.-]+\s*=\s*"[^"]*")*)\s*(\/?)>|([^<]+)/g;
    let at = 0;
    let m: RegExpExecArray | null;
    while ((m = token.exec(html))) {
      if (m.index !== at) {
        throw new Error("the fake DOMParser stopped at " + JSON.stringify(html.slice(at, m.index)));
      }
      at = token.lastIndex;
      const [, close, tag, attrs, selfClosed, text] = m;
      const top = stack[stack.length - 1];
      if (text !== undefined) {
        top.appendChild(textEl(decodeEntities(text)));
        continue;
      }
      if (close) {
        const open = stack.pop();
        if (!open || open.tag !== tag.toLowerCase()) {
          throw new Error(
            "the fake DOMParser: </" + tag + "> closes <" + (open?.tag ?? "nothing") + ">",
          );
        }
        continue;
      }
      const el = new El(tag);
      for (const a of attrs.matchAll(/([\w:.-]+)\s*=\s*"([^"]*)"/g)) {
        el.setAttribute(a[1], decodeEntities(a[2] ?? ""));
      }
      top.appendChild(el);
      if (!selfClosed) stack.push(el);
    }
    if (stack.length !== 1) {
      throw new Error("the fake DOMParser left " + (stack.length - 1) + " elements open");
    }
    return { body };
  }
}

/** Every element the page called focus() on, newest last. Cleared by each runPage(). */
export const focusCalls: El[] = [];

/** The element that holds the caret — `document.activeElement`, which the fake document answers with. */
export let focusedEl: El | null = null;

export function textOf(e: El): string {
  return e.textContent + e.children.map(textOf).join("");
}

/**
 * The keydown fields the page's handler reads, and nothing else — a fake event carrying more would be
 * pretending to be a KeyboardEvent.
 */
export interface KeyEv {
  key: string;
  ctrlKey?: boolean;
  shiftKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  preventDefault: () => void;
}

/**
 * The click fields the tab handler reads. The four modifiers are all of it, and they matter: a modified
 * click must be LEFT to the browser, so a fake that omitted them could not tell the two paths apart.
 */
export interface ClickEv {
  metaKey?: boolean;
  ctrlKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
  preventDefault: () => void;
  /** A click inside a tab row can stop itself here, so the tab under it never sees it. The fake has no
   * bubbling, so a test that means "bubbled" calls the tab's handler itself unless this was called --
   * which is what the browser does. */
  stopPropagation?: () => void;
}

export interface Sockish {
  /** A message's `data` is a STRING for JSON and a BLOB for a frame the machine compressed (`deliverBytes`). */
  onmessage?: (e: { data: string | Blob }) => void;
}

/** What the page read out of the address it was served at, appended to the bundle as `READS`. */
export interface PageReads {
  /** The session this page is about, or "new" — `HERE`, PANEL_JS. */
  here: string;
  /** Whether this page is the settings page — `provOnSettings`, PANEL_JS. */
  onSettings: () => boolean;
  /** Where the page is mounted, which is what its own requests are built from. */
  base: string;
  /** The URL the panel puts an app in a frame at — `appUrl`, conversation.js. */
  appUrl: (id: string) => string;
  /**
   * THE IN-PAGE SWITCH ITSELF (`switchTo`, conversation.js), for the one case a press cannot reach: an id
   * that names no address at all. A row with no `href` is not a link, so no click can hand the page an id
   * like `undefined`; the function is what such a switch IS, and a test of its refusal has to call it
   * (card t20261024-034422-d92f).
   */
  switchTo: (id: unknown, push?: boolean) => void;
}

/**
 * WHAT THE PAGE MADE OF ITS OWN ADDRESS, returned out of the script.
 *
 * The page's readings of `location` are LOCAL to the bundle — a page runs as one function body here — so a
 * test that wants to assert "this page knows it is session s1" has to have the script hand the values back
 * rather than read them off the DOM, where they show up only as consequences.
 */
const READS =
  "\n; return { here: HERE, onSettings: provOnSettings, base: contentBase, appUrl: appUrl, switchTo };";

/** The object URL sequence, module-wide: see `createObjectURL` in runPage. */
let urlCount = 0;

/**
 * ONE CLOCK THE PAGE ARMED: the callback, with the delay it asked for on `ms`.
 *
 * THE DELAY IS ON THE FUNCTION because the page's two send clocks are told apart by their NUMBERS and not by
 * their order -- "fire the last one" was how a test said "the first wait ran out" while there was one chain of
 * them, and with a deadline and a ceiling armed together it would fire the ceiling and prove nothing
 * (`tests/client_two_clocks_test.ts`). A test fires the clock it means, by the number it asked for.
 */
export type Armed = (() => void) & { ms?: number };

/** Fires the newest armed clock that asked for `ms`, and says so when the page armed none. */
export function fireArmed(timers: Armed[], ms: number): void {
  for (let i = timers.length - 1; i >= 0; i--) {
    if (timers[i].ms === ms) {
      timers[i]();
      return;
    }
  }
  throw new Error(
    "the page armed no clock for " + ms + "ms; it armed: " + timers.map((t) => t.ms).join(", "),
  );
}

export function runPage(
  opts: {
    execCommand?: true | false | "throw";
    /** `id` is separate from `name` on purpose: a sub-agent's app is registered as `<name>@<owner>`, and
     * the id is what every URL on this page is built from. */
    apps?: {
      name: string;
      id?: string;
      agent?: string;
      player?: boolean;
      viewers?: number;
      /** New bytes under the app (a re-registration). The panel reloads a frame it is already showing. */
      version?: number;
      /** The app's bytes' IDENTITY (loombot/registered.ts), quoted as the ETag it would ride a header with:
       * what the panel reloads a frame on now -- the version's direction is the no-tag fallback. */
      etag?: string;
      /** The app's display label, when it registered one: the tab and the panel bar show it, the URL never. */
      title?: string;
      /** How many times this app has asked to be REVEALED — loombot's own count, never reset, so a page acts
       * on it MOVING and not on its value (loombot/registered.ts, loombot/web.ts drawTabs). */
      reveal?: number;
    }[];
    /** Which workspace this load is of — the page reads it out of the path, as `HERE`. */
    here?: string;
    /**
     * HOW LONG ONE SESSION'S `/apps` ANSWER TAKES, in ms. The tab strip's read is the one request whose
     * answer can be about a session the page has already LEFT — a switch moves `HERE` while it is in the air
     * — and `client/conversation.js` `refreshTabs` drops such an answer rather than draw it: a list for the
     * session just left clears every reveal mark and then the arriving session's own strip reads as a
     * reveal, which mounts an app into a conversation nobody opened it in (card t20261025-022128-31f0). A
     * test that wants that window has to be able to slow ONE answer down and leave the other alone.
     */
    appsDelay?: (id: string) => number;
    /**
     * WHAT THE MACHINE REFUSES THE TAB STRIP WITH (card t20261106-181205-staletab): a status and a body,
     * exactly as `GET /session/<id>/apps` answers one — 404 `{ok:false, reason:"no such session: <id>"}` for a
     * session loombot no longer has, 401 for a browser whose cookie has run out (the guard, before the route),
     * 403 for a name the door refuses. The body is both TEXT and JSON, because loombot's own 404 is JSON and
     * the guard's 401 is text/plain: a page that reads only one of the two is a page that cannot tell them
     * apart. Omitted, every session answers its list.
     */
    appsRefused?: (id: string) => { status: number; body: string } | undefined;
    /**
     * SESSIONS WITH NO APP OF THEIR OWN: their `/apps` answer is the empty list. A rig where every session
     * answers with the same apps cannot model the thing a switch has to get right — a strip that belongs to
     * the session you have LEFT — so the one test about a stale list needs this.
     */
    appsNone?: string[];
    /**
     * THE PAGE'S WHOLE PATH, when it is not `/session/<here>`: the REMOTE client is served from the edge at
     * `/server/<device>/...` (`docs/client-split-step2.md`, 2d), and that address is the one `HERE`,
     * `provOnSettings` and `base` read — so a test of the prefixed shape has to be able to say what the
     * address is rather than only which session it names.
     */
    path?: string;
    /** A storage that OUTLIVES the load, so a switch away and back can be tested: three loads sharing
     * one Map is what a browser does, and one runPage call cannot show it. */
    store?: Map<string, string>;
    /** What POST /session/<id>/upload answers for a PICTURE ON ITS WAY OUT -- at the send, since 2026-10-22 -- and
     * refused with any other cause: the composer says the machine's own sentence. The default is a chip. */
    upload?: (name: string, n: number) => Record<string, unknown>;
    /** THE UPLOAD ANSWERED NOTHING (card t20261025-064420-a7dd): the fetch itself rejects with this
     * message, which is the link failing and not the machine refusing. */
    uploadThrows?: (name: string, n: number) => string | undefined;
    /** THE UPLOAD'S ANSWER IS NOT JSON (a bare 500 the route did not word, an edge's error page, an older
     * machine's text 404): `json()` rejects, which is the shape the page's answer-reader falls back on. */
    uploadText?: string;
    /** The status the non-JSON answer carries, when 500 is not the story (an edge's 502, say). */
    uploadStatus?: number;
    /**
     * THE UPLOAD MEETS THE GUARD (card t20261027-042210-28cd): the FIRST `n` uploads answer `401 text/plain`
     * -- the machine's own sentence for a request with a session that has run out, which is the state every
     * page is in fifteen minutes after its last sign-in (`sessions.ts` SESSION_TTL_MS) and after every
     * loombot restart. What the page does with it is the subject: renew (`device` below), ask once more, and
     * if nothing can be renewed, say what the machine said.
     */
    uploadStale?: number;
    /** The body of that 401, when a test wants its own words. The default is loombot's sentence. */
    uploadStaleText?: string;
    /**
     * THE DEVICE KEY THIS BROWSER HAS IN INDEXEDDB, or none. `client/device.js` `signIn` is what turns a 401
     * back into a session, and it can only do it with a key: this is that key, in the shape the module reads
     * (`{ id, key }` under `self`), so a rig can tell "this browser can sign itself in again" from
     * "this one cannot". The door's two exchanges are answered by the fake fetch below.
     */
    device?: { id: string; key: CryptoKey };
    /**
     * THE DRAFT'S BYTES (IndexedDB), keeping what the page put there across loads the way `store` keeps
     * localStorage: a chip is a `Blob` under a key this page minted, and a reload is only worth testing if it
     * finds the same bytes. Absent, this load gets its own, which is what a browser does NOT do.
     */
    draft?: Map<string, unknown>;
    /**
     * What a plain GET of the page's own /ws path answers once its socket has closed — the question the
     * page asks before retrying. A status, or `"unreachable"` for a server that is not there (a restart).
     *
     * A FUNCTION IS A SEQUENCE (card t20261106-181205-staletab): it is handed which probe this is (1 for the
     * first) and answers what the machine says to THAT one. That is the only way to model the owner's
     * sequence — the guard's 401 first, the renewal `authedFetch` makes, and then the 404 that says the
     * session is gone — which is one machine answering twice and not two machines.
     */
    probe?: number | "unreachable" | ((n: number) => number | "unreachable");
    /** When given, the page's setTimeout callbacks are COLLECTED here instead of run, so a test can see
     * whether a retry was scheduled and fire it by hand (`fireArmed`). Absent, setTimeout is the real one. */
    timers?: Armed[];
    /**
     * THE PAGE'S CLOCK, WHEN A TEST WANTS TO MOVE IT. `Date.now()` is the one clock the send path reads (the
     * ceiling is counted from the Enter), so a test that could not move it would have to wait fifteen real
     * seconds for a sentence. Absent, the page gets the real `Date`.
     */
    clock?: { at: number };
    /**
     * THE BYTES TAKE AS LONG AS THE TEST SAYS: a `POST /upload` does not answer until this settles. The
     * upload phase spends part of the press's ceiling, and that is only observable if a test can hold the
     * bytes in the air while it moves the clock.
     */
    uploadGate?: Promise<void>;
    /** What GET /workspaces answers (the panel poll), as registry.list() rows. Absent, the old non-array
     * answer, which the panel ignores. */
    workspaces?: Record<string, unknown>[];
    /**
     * WHAT `POST /session/<id>/open` ANSWERS — the row the switch asked the machine to start
     * (`client/panel.js` `panelOpen`). `{ ok: true, row }` is the real answer; omitted, the rig answers
     * `{ ok: true }` with no row, which is a machine that started nothing the page can draw.
     */
    open?: (id: string) => Record<string, unknown> | undefined;
    /**
     * WHAT THE MACHINE REFUSES THE START WITH (card t20261024-181820-e632): a status and the TEXT body,
     * exactly what loombot answers — 404 `no such session: <id>` for a stale row, 500 `cannot open ...`
     * for one it cannot start, and — the OLDER MACHINE — the generic fallthrough 404, body `not found`.
     * The page must say this body, not swallow it.
     */
    openRefused?: (id: string) => { status: number; body: string } | undefined;
    /** The open request itself fails to answer: the wire, not the machine. The page says so too. */
    openThrows?: (id: string) => string | undefined;
    /**
     * WHAT `POST /apis/sessions` ANSWERS, when a test starts a session from the page. `{ok: true, id, held:
     * true}` is this machine; `{ok: true, id}` with NO `held` is an older one, and the difference is the
     * deploy-order fallback (`handOver`, client/conversation.js). Omitted, the page is answered as a machine
     * with no session route at all.
     */
    started?: Record<string, unknown>;
    /** The viewport width the page sees as innerWidth: 1280 (a desktop) unless given. 720 and under is
     * the phone layout, where the workspace list is a drawer. */
    width?: number;
    /** What THIS window is as `innerHeight`: 800 unless given. A page inside a frame as tall as its own
     * content reads its own height here, which is the geometry `frame` exists to reproduce. */
    innerHeight?: number;
    /** THE PAGE'S ADDRESS SEARCH, verbatim ("?composerprobe=1"): the gap probe mounts on it, and a
     * test that wants the probe has to be able to put the parameter on the address. */
    search?: string;
    /** A HEIGHT FOR #bar, as its offsetHeight, with #composerform built inside it (the row's seat,
     * 032b595): the band's seat is the question of card t20261024-183405-a7de, and a test that asserts
     * what the band was computed FROM needs a bar that is not the form and a form that is not the bar.
     * Absent -- the default -- #bar is missing from the rig exactly as before, which is what keeps
     * barHidden() inert and every fake-driven path unchanged. */
    barHeight?: number;
    /** THE SHELL'S WINDOW, when this load is served as a same-origin FRAME. IT CHANGES NOTHING THE PAGE
     * READS (card t20261028-043441-1e6c): the transcript scrolls itself inside whatever frame it is in, so
     * the parent can never be the reader's window -- these are the numbers a test sets to prove the page
     * ignored them. Absent -- the default -- the page is a top document, which is what loombot serves. */
    frame?: { scrollY?: number; innerHeight?: number; scrollHeight?: number };
    /**
     * THE PAGE A BROWSER IS IN WHEN ITS KATEX NEVER ARRIVED: the library's own bytes are cut out of the
     * script this rig compiles, so `katex` is a name nothing declares and the math path throws a
     * ReferenceError exactly as it would if the file had been split out and 404ed.
     *
     * IT CANNOT HAPPEN WHILE THE BUNDLE IS INLINED, which is why it is worth a switch: the degradation is
     * the precondition of that split (a formula must still be READABLE), and no other test can reach it --
     * a page that carries the library cannot be asked what it does without it.
     */
    noKatex?: boolean;
    /**
     * THE SCRIPT THIS PAGE RUNS, when it is not the served session page's. One test needs it and names why
     * where it builds it: `tests/page_script.ts` `SESSION_LINK_STUB_JS`, the same page with its link
     * question replaced by a stub (cards a642 / c1de). Everything else in the rig is unchanged - the fake
     * document, the fake socket, the store - because the page under the stub IS the served page.
     */
    script?: string;
  } = {},
): {
  log: El;
  nodes: Record<string, El>;
  deliver: (payload: unknown) => void;
  /** The same socket delivering BINARY — a compressed frame — as a Blob, which is what both homes use. */
  deliverBytes: (bytes: Uint8Array) => void;
  sent: string[];
  body: { dataset: Record<string, string>; scrollHeight: number; children: El[] };
  store: Map<string, string>;
  /** THE BYTES THE PAGE KEPT, by chip key: IndexedDB, the draft's half that is not in localStorage. */
  bytes: Map<string, unknown>;
  /** Every object URL the page made and has not revoked, with the blob behind it. */
  urls: Map<string, unknown>;
  /**
   * THE SERVER SAYING A LIST MOVED, which is what the page's own 3 s poll used to be: loombot nags the socket
   * and the page re-reads. This is the ONLY way a SECOND answer reaches drawTabs or the panel now (2026-10-19,
   * card t20261019-213042-a6d0: the conversation page has no clock at all, see client/conversation.js).
   *
   * apps by default, because that is what a strip test is asking about; sessions for the panel's own list.
   */
  nudge: (event?: "sessions" | "apps", frame?: Record<string, unknown>) => Promise<void>;
  /** The page's own clock, when it installed one: this page has NONE since the poll went. */
  clock: () => (() => void) | null;
  /**
   * EVERY READ OF THE SESSION LIST THIS LOAD MADE, in order. A frame that carries its rows costs none of
   * these (client/panel.js panelApplyFrame), which is the property the card is about — so it is counted
   * rather than implied.
   */
  reads: string[];
  /** Every element the page asked for the caret, in order. Empty is the claim the app panel makes. */
  focused: El[];
  /** The names of the files the page UPLOADED, in order — a paste refused at the page is not in here. */
  uploads: string[];
  /** Every ask the door's own exchange was made with, in order: `challenge` then `session`, or neither. */
  renewals: string[];
  /**
   * THE BODIES OF EVERY `POST /apis/sessions` this load sent, in order: what the picker asked the machine
   * for. `{text}` alone is the plain start; `{text, hold: true}` is the first message that has PICTURES in it,
   * and it is the difference between a machine that can take them with the words and one that cannot.
   */
  starts: unknown[];
  /** Close the current socket, as a server going away does — or, with a code, as loombot closing it does. */
  closeSocket: (code?: number) => void;
  /** Fire the CURRENT socket's onopen, as a reconnect that succeeded does -- the page flushes its queue. */
  openSocket: () => void;
  /** How many sockets the page has built: 1 at load, one more per reconnect. */
  sockets: () => number;
  /**
   * EVERY SOCKET THIS LOAD BUILT, in order — so a test can look at the one the page LEFT BEHIND, not only the
   * one it holds (card t20261101-013054-4075: a rebuilt exchange must be closed, not abandoned).
   *
   * `readyState` IS ON IT because a page's own answer to "can this exchange still carry a frame" is that
   * number (`client/conversation.js`, the `onLinkUp` subscription), and a test that drives a socket which never
   * opened has to be able to say so: 0 is CONNECTING, 1 OPEN (the default), 3 CLOSED.
   */
  socketsMade: () => { closed: boolean; readyState: number }[];
  /** The URLs the page fetched to ask why its socket closed. */
  probes: string[];
  /**
   * EVERY `GET /session/<id>/apps` THIS LOAD MADE, by id, in order — one per redraw of the tab strip. A session the
   * machine has already refused must not be asked about again, and this count is the only place that shows it
   * (card t20261106-181205-staletab).
   */
  appReads: string[];
  /**
   * Every scroll the page asked for, oldest first, as [0, y] -- the bottom-follow, and foldApp's phone-only
   * jump to it. IT IS #log's scrollTop NOW (card t20261028-043441-1e6c) and not a window's scrollTo: the
   * transcript is the only thing in the page that moves, so every one of these is a write to it.
   */
  scrolls: [number, number][];
  /** Put the reader where they are, in px from the top of the transcript: `#log.scrollTop`, unsettled (no
   * scroll event is fired). Fire `logScroll()` for the reading that follows it, as a browser would. */
  scrollY: (y: number) => void;
  /** FIRE #LOG'S OWN SCROLL EVENT, which is the reader moving: the page answers with atBottom and the edge
   * memory (PANEL_JS readerMoved). The window's events are `win` and are no longer the reader's. */
  logScroll: (e?: unknown) => void;
  /** THE VIEWPORT CHANGING SIZE UNDER THE READER: 844 -> 508 is a soft keyboard opening. The page
   * reads innerHeight as a bare name, so the rig hands it a valueOf object (see viewportH above). */
  innerHeight: (h: number) => void;
  /** Fire the page's DOCUMENT-level listeners for one event type, as a real document would dispatch it. */
  fire: (type: string, e: unknown) => void;
  /** The same for the WINDOW's, which is where Escape and the click-anywhere-else dismiss live. */
  win: (type: string, e?: unknown) => void;
  /** What the page read out of the address it was served at (see `PageReads`). */
  page: PageReads;
  /** EVERY `POST /session/<id>/open` this load issued, by id (see `opens` in runPage). */
  opens: string[];
  /** Every address move the page made (`pushState`/`replaceState`), in order, as the browser would. */
  address: { how: string; url: string }[];
  /** THE LAYOUT VIEWPORT'S HEIGHT, as `documentElement.clientHeight`: the walk corrector reads it
   * beside innerHeight, and the phone holds the two apart (round one), so a test pins it in numbers. */
  dcm: (n: number) => void;
  /** The visual viewport's offset from the layout viewport's top, as `vv.offsetTop`. */
  vvTop: (n: number) => void;
  /** The visual viewport's height, as `vv.height` -- by default the same slot innerHeight reads. */
  vvHeight: (n: number) => void;
  /** Fire the page's visualViewport listeners for one event type, as the browser would. */
  vv: (type: string, e?: unknown) => void;
  /** The event kinds the page registered on the visual viewport, once each, sorted. */
  vvKinds: () => string[];
  /** THE SHELL'S window, when `frame` was given: where it is scrolled to, the events the page would hear
   * from it, and every scroll the page asked IT for (the frame's OWN window is `scrolls`). */
  parent?: {
    scrolls: [number, number][];
    scrollY: (y: number) => void;
    scrollHeight: (h: number) => void;
    fire: (type: string) => void;
  };
} {
  const probes: string[] = [];
  const scrolls: [number, number][] = [];
  // HOW FAR DOWN THE READER IS, mutable: the page reads the bare name (atBottom, and the reader's place
  // it keeps), so a test that only ever sees 0 cannot build "scrolled up in the history" at all. It is
  // handed to the script as an object with a valueOf, which every use in the page coerces anyway.
  let pageScrollY = 0;
  // THE VIEWPORT'S HEIGHT, mutable: the page reads innerHeight as a bare name in arithmetic and
  // comparisons, so the rig hands it an object every use coerces -- the same shape as scrollY. A
  // setter goes out on the bag, because the thing the gap probe exists to measure is the viewport
  // CHANGING SIZE under the reader (a soft keyboard opening), and a constant cannot say that.
  let viewportH = opts.innerHeight ?? 800;
  // THE LAYOUT VIEWPORT'S HEIGHT, mutable beside it: the walk corrector reads documentElement.clientHeight
  // BESIDE innerHeight, because the phone reports the VISUAL viewport in innerHeight while the layout
  // stays put (round one) -- so a test drives the two SEPARATELY. The default is the same valueOf object
  // innerHeight carries (the desktop truth: the window IS the layout viewport), and dcm(n) pins a number.
  let documentElementH: number | { valueOf(): number } = { valueOf: () => viewportH };
  // THE VISUAL VIEWPORT, mocked the way the phone measures it: offsetTop/pageTop plain, height the same
  // mutable slot innerHeight reads (the phone reports the visual viewport there), listeners recorded so a
  // test can fire what the page registered. The defaults are the flush desktop shape -- offset 0, height
  // the reported viewport -- so every page run computes a shortfall of 0 and the correction stands down.
  const vvListeners: [string, (e: unknown) => void][] = [];
  let vvHeight: number | { valueOf(): number } = { valueOf: () => viewportH };
  const fakeVV = {
    offsetTop: 0,
    pageTop: 0,
    get height() {
      return vvHeight;
    },
    addEventListener(type: string, fn: (e: unknown) => void) {
      vvListeners.push([type, fn]);
    },
  };
  let built = 0;
  /** Every socket this load built, in order — so a test can look at the one the page LEFT BEHIND. */
  const made: FakeWS[] = [];
  const uploads: string[] = [];
  // Every frame the page put on the wire. Recorded rather than discarded so a test can assert a key chord
  // did NOT send the draft — silence is the property, and a no-op send() cannot show it.
  const sent: string[] = [];
  focusCalls.length = 0;
  focusedEl = null;
  // THE POLL CLOCK, faked. The page polls /workspaces and /session/<id>/apps on a 3s interval and a test cannot
  // wait three seconds — so the callback is captured and fired by hand. Everything drawTabs does on a
  // SECOND answer (a reveal, new bytes under an open app, an app that has gone) is unreachable without it,
  // and the fake also stops every runPage() leaving a real repeating timer behind the test that made it.
  let tick: (() => void) | null = null;
  // WHAT THE RIG COMPILES: THE SESSION PAGE'S SCRIPT, from the bundler (`tests/page_script.ts`), and --
  // unless `noKatex` -- the file loombot serves AHEAD of it, run first in the same scope. The document itself
  // carries an EMPTY script element now (a seam `loombot/page_assets.ts` fills with a `src`), so reading the
  // code out of `PAGE` would compile nothing at all: the rig is the page's bytes.
  // In a browser they are two scripts of one document, which share one
  // global; here they are two pieces of one function body, which shares one scope. The library's last line
  // declares `katex` for the code below it either way, and that is what the page's math path reads.
  //
  // `noKatex` IS THE PAGE THE BROWSER IS IN WHEN THAT REQUEST DOES NOT ARRIVE -- a 404, a timeout, an
  // extension -- and it stays the strongest form of the test: the name is then declared NOWHERE, so the
  // math path's reference to it throws, and the source is drawn instead. WHAT THAT PROVES IS ASSERTED, not
  // assumed: a file that did not declare the name would leave this test passing for the wrong reason.
  const pageBody = () => {
    const src = withoutImports(opts.script ?? SESSION_JS) + READS;
    if (opts.noKatex) return src;
    assert(
      KATEX_JS.includes("var katex = self.katex"),
      "the file loaded ahead of the page does not declare `katex` in this rig, so its absence would prove nothing",
    );
    return KATEX_JS + "\n" + src;
  };
  const nodes: Record<string, El> = {
    log: new El(),
    in: new El(),
    status: new El(),
    // THE ROW'S CARD (2026-12-18): `client/status_row.js` owns it, and the rig's document must hold one.
    statuscard: new El(),
    // THE CONTEXT READING is its own element, between the count and the end of the row (2026-10-09): the row
    // is word, then count, then ctx, and the dots between them are CSS, so a part with nothing to say
    // leaves no separator behind.
    ctx: new El(),
    // THE AGENT COUNT and its card, beside the status text (`loombot/web.ts` #statusrow).
    statusrow: new El(),
    agents: new El(),
    agentcount: new El(),
    agentcard: new El(),
    // THE APP PANEL. getElementById returns undefined for anything missing here, so an element the page
    // uses unconditionally — appframes is the container the pool hangs its frames in (one per open app,
    // built by openApp through document.createElement, which the fake below answers) — must exist or the
    // whole script throws before a single test runs. (The panel's bar -- appname, appfold -- is gone:
    // 2026-09-26. The one static appframe went with card t20261025-165029-f0bb: a test that wants a frame
    // reads it out of appframes.children, by data-app and data-session.)
    tabs: new El(),
    app: new El(),
    appframes: new El(),
    appgrip: new El(),
    // THE COMPOSER'S ATTACHMENT CHIPS and its refusal line (a paste that was not attached).
    chips: new El(),
    composermsg: new El(),
    // THE PANEL'S OWN LINE (in the drawer), which panelOpenSaid writes beside the composer's: a test that
    // asserts a refusal was SAID reads both, because a phone shows only the composer's.
    panelmsg: new El(),
    // THE WELCOME (shared/web_page_html.ts #welcome), which SHIPS HIDDEN and which the page script reveals on
    // the picker alone. Set here as the markup ships it -- a fake element does not parse HTML, so an attribute
    // the page reads at load has to be here or the test reads null where a browser reads "true".
    welcome: Object.assign(new El("section"), { hidden: true }),
    // THE TOP ROW (loombot/web.ts #top): the list control and its attention badge, which ships hidden; where
    // you are (phone only, by CSS); the app menu's control.
    menu: new El("button"),
    menubadge: Object.assign(new El("span"), { hidden: true }),
    // #where itself: the line a phone draws, which now carries the tooltip that used to be only on the
    // name inside it, since the stylesheet hides the name (2026-10-02).
    where: new El("span"),
    wheredot: new El("span"),
    wherename: new El("span"),
    // THE APP CONTROL and its menu (2026-09-30): one button in the row, everything else behind it.
    //
    // BOTH SHIP IN THEIR CLOSED STATE, as the markup does — a fake element does not parse HTML, so an
    // attribute the page relies on being there at load has to be set here or the test reads null where a
    // browser reads "false". The markup itself is asserted in "web top row".
    appmenubtn: Object.assign(new El("button"), { "aria-expanded": "false" }),
    appmenulabel: new El("span"),
    appmenu: Object.assign(new El(), { hidden: true }),
    appmenusep: new El(),
    appclose: new El("button"),
    // THE WORKSPACE LIST and the phone drawer's scrim, which the page wires at load.
    panel: new El(),
    scrim: new El(),
    // THE LIST ITSELF, which drawPanel fills from the /workspaces answer -- and where each row's ⋯ menu,
    // and so 'Interrupt', lives.
    wslist: new El(),
  };
  // THE BAR AND THE FORM IN IT, only when a test asks for a bar with a height: the form is the row's
  // seat (032b595) and the bar wraps it, so the two report DIFFERENT heights and a test can tell which
  // one the band was written from. Half the bar's height, so the difference is visible in an assertion.
  if (opts.barHeight !== undefined) {
    const barNode = new El("div");
    (barNode as unknown as { offsetHeight: number }).offsetHeight = opts.barHeight;
    const formNode = new El("form");
    (formNode as unknown as { offsetHeight: number }).offsetHeight = Math.round(opts.barHeight / 2);
    barNode.children.push(formNode);
    nodes.bar = barNode;
    nodes.composerform = formNode;
  }
  const doc = {
    // A DOCTYPE IS WHY: KaTeX refuses to draw into a document in quirks mode (it warns and swaps its DOM
    // renderer out), and a document with no doctype is exactly that. loombot serves a doctype, so the fake
    // carries what a real one would report -- otherwise every run of this rig prints its warning.
    compatMode: "CSS1Compat",
    // THE LAYOUT VIEWPORT, which the walk corrector reads beside innerHeight (see documentElementH above).
    documentElement: {
      get clientHeight() {
        return documentElementH;
      },
    },
    getElementById: (id: string) => nodes[id],
    // WHICH CONTROL HAS THE CARET. A browser blurs a control the moment it is disabled, so this is what a
    // page reads to know whether re-enabling one should put the caret back (see `El.focus` above).
    get activeElement() {
      return focusedEl;
    },
    createElement: (t: string) => new El(t),
    // The panel's click-anywhere-else dismiss registers here AT LOAD, so this must exist for the same
    // reason `appframe` does: one missing member and the whole script throws before a test runs. Recorded
    // rather than dropped, so a test in this file could fire one if it ever needs to.
    docListeners: [] as [string, (e: unknown) => void][],
    // THE ONE DESCENDANT QUERY THE PAGE MAKES: `closesDrawer`'s marking loop asks
    // "#panel .open.current" before it marks the link a reader just pressed, and with the fake's elements
    // now carrying a classList that loop runs. Matched the way the DOM matches the compound - every
    // class of the LAST part on the element - but the SCOPE is the fake's own shape: #panel and the list
    // it owns are separate roots here, so the search walks the panel's trees rather than one document.
    // A shape the fake cannot read throws, so a second caller is an edit here and not a silent [] answer.
    querySelectorAll(selector: string): El[] {
      const parts = selector.split(/\s+/).filter((p) => p !== "");
      const last = parts[parts.length - 1] ?? "";
      if (!last.startsWith(".")) {
        throw new Error("fake querySelectorAll: the last part must be a class: " + selector);
      }
      const classes = last.slice(1).split(".").filter((c) => c !== "");
      const scope = parts.slice(0, -1);
      if (scope.length > 1 || (scope[0] !== undefined && !scope[0].startsWith("#"))) {
        throw new Error("fake querySelectorAll: at most one #id scope: " + selector);
      }
      const all = nodes as unknown as Record<string, El>;
      const roots: El[] = scope.length === 0
        ? Object.values(all)
        : [all[scope[0].slice(1)] ?? new El()].concat(scope[0] === "#panel" ? [all.wslist] : []);
      const out: El[] = [];
      const walk = (e: El): void => {
        const cls = e.className.split(/\s+/).filter((c) => c !== "");
        if (classes.every((c) => cls.includes(c))) out.push(e);
        for (const c of e.children) walk(c);
      };
      for (const r of roots) walk(r);
      return out;
    },
    addEventListener(type: string, fn: (e: unknown) => void) {
      doc.docListeners.push([type, fn]);
    },
    createTextNode: (t: string) => {
      const e = new El("#text");
      e.textContent = t;
      return e;
    },
    // dataset is how the panel marks itself open, and style.setProperty is how the grip stores the split
    // width — both on <body>, both real DOM surfaces, so the fake carries them rather than the page
    // working around their absence.
    body: {
      scrollHeight: 0,
      dataset: {} as Record<string, string>,
      // THE END OF THE BODY is where this page mounts what it builds (the rename scrim, the settings
      // sheet, the gap probe), and a real body takes appendChild -- so the fake does too, keeping the
      // order, which is the page's whole paint-order argument.
      children: [] as El[],
      appendChild(c: El): El {
        this.children.push(c);
        return c;
      },
      style: {
        props: {} as Record<string, string>,
        setProperty(k: string, v: string) {
          this.props[k] = v;
        },
      },
    },
    /**
     * THE EDITOR, which the kill keys go through on purpose: a textarea edited with `value` or
     * `setRangeText` cannot be undone, and only a deletion performed by the editor lands on the undo stack
     * (measured in Chrome — see the page comment). So the page calls this, and a fake without it would make
     * every kill throw.
     *
     * Models what Chrome does with a selection: the selected text goes and the caret collapses where it
     * started. It acts on `#in` because that is the only thing the page ever edits and the fake has no
     * focus model — pretending to track focus would be the fiction here, not this.
     *
     * `opts.execCommand` is how the page FALLBACK gets tested: `false` is a browser that refuses the
     * command, `"throw"` one that has removed it. Both must still delete the text, without undo.
     */
    execCommand: (cmd: string): boolean => {
      if (cmd !== "delete") throw new Error("fake execCommand: only 'delete' is implemented");
      if (opts.execCommand === "throw") throw new Error("execCommand is gone in this browser");
      if (opts.execCommand === false) return false;
      const i = nodes.in;
      i.value = i.value.slice(0, i.selectionStart) + i.value.slice(i.selectionEnd);
      i.selectionEnd = i.selectionStart;
      return true;
    },
  };
  // **THE LOG'S SCROLL BOX, AND IT IS THE PAGE'S ONLY SCROLL CONTAINER** (card t20261028-043441-1e6c). The
  // document does not scroll at all any more -- the shell is a grid and the transcript fills its own row --
  // so the three numbers the page reads are #log's own: where the reader is (scrollTop), the room they see
  // the transcript through (clientHeight), and how tall it is (scrollHeight). They are wired to the SAME
  // controls a test already drives, so a test's geometry means what it always meant, read off the box that
  // moves: `scrollY(y)` puts the reader at y, `innerHeight(h)` is the room (the page read the window's
  // height for exactly that before), and `body.scrollHeight` is the transcript's height. A WRITE to
  // scrollTop is the page's own bottom-follow, so it is recorded in `scrolls` as [0, y] -- the shape the
  // old scrollTo(0, y) left behind -- which is what every fold and render assertion is about.
  Object.defineProperties(nodes.log, {
    scrollTop: {
      get: () => pageScrollY,
      set: (y: number) => {
        pageScrollY = y;
        scrolls.push([0, y]);
      },
    },
    clientHeight: { get: () => viewportH },
    scrollHeight: { get: () => doc.body.scrollHeight },
  });
  // THE SHELL'S WINDOW, when this page is a FRAME in one (opts.frame): a window in the parts the page USED
  // to touch -- where it is scrolled to, how tall it is, how far down its document goes, and the scrolls it
  // was asked for. THE PAGE READS NONE OF IT ANY MORE (card t20261028-043441-1e6c): the transcript scrolls
  // itself inside whatever frame it is in, so the shell's window can never be the reader's, and the one
  // thing a test can say about it is that the page neither read it nor asked it to scroll. It stays here so
  // that a load served as a frame is still served as a frame.
  const parentScrolls: [number, number][] = [];
  const parentListeners: [string, (e: unknown) => void][] = [];
  const parentWin = {
    scrollY: opts.frame?.scrollY ?? 0,
    innerHeight: opts.frame?.innerHeight ?? 800,
    document: { body: { scrollHeight: opts.frame?.scrollHeight ?? 0 } },
    scrollTo: (y: number, x: number) => void parentScrolls.push([y, x]),
    addEventListener: (type: string, fn: (e: unknown) => void) =>
      void parentListeners.push([type, fn]),
  };

  /**
   * THE PAGE'S ADDRESS, as the page reads it: handed in as `location`, and the base a fake socket resolves
   * its own URL against (FakeWS, below).
   *
   * THE FIELDS THE PAGE ACTUALLY READS (2026-10-18). It reads eight: pathname, href, host, origin, and the
   * three that were missing here - `protocol` (the scheme `openConversationSocket` builds its URL from),
   * `search`, and `replace`. The old four were enough while the page's mount was a load-time CONSTANT; now
   * that the mount is read off `location`, a fake that is missing a field fails somewhere unrelated to the
   * test's subject - which is what a SOCKET missing one did too (`FakeWS.url`, below).
   */
  const fakeloc = {
    pathname: opts.path ?? "/session/" + (opts.here ?? "x"),
    href: "http://localhost" + (opts.path ?? "/session/" + (opts.here ?? "x")) +
      (opts.search ?? ""),
    search: opts.search ?? "",
    protocol: "http:",
    replace: () => {},
    host: "127.0.0.1:1",
    origin: "http://127.0.0.1:1",
  };
  /**
   * THE BROWSER'S HISTORY, WHICH A PAGE HAS AND THIS RIG DID NOT (2026-10-24, card
   * t20261024-035214-0959).
   *
   * `client/conversation.js` `switchTo` moves the address with `history.pushState`, wrapped in a try/catch
   * whose fallback is `location.href = ...` and RETURN: with no `history` in scope the push threw, the
   * switch left the page at the address it was loaded on, and nothing after it ran — so a test of what a
   * switch does would have passed while measuring only the fallback. The fake follows a push the way the
   * browser does (the address moves, no document loads, no event fires) and records every move, which is
   * also how a test says WHERE the reader came to be.
   */
  const address: { how: string; url: string }[] = [];
  const moveAddress = (url: string) => {
    const abs = new URL(url, "http://localhost" + fakeloc.pathname);
    fakeloc.href = abs.href;
    fakeloc.pathname = abs.pathname;
    fakeloc.search = abs.search;
  };
  const fakeHistory = {
    length: 1,
    pushState: (_state: unknown, _title: string, url?: string) => {
      address.push({ how: "pushState", url: String(url ?? "") });
      if (url) moveAddress(String(url));
    },
    replaceState: (_state: unknown, _title: string, url?: string) => {
      address.push({ how: "replaceState", url: String(url ?? "") });
      if (url) moveAddress(String(url));
    },
    back: () => {},
    forward: () => {},
  };
  let sock: Sockish & {
    onclose?: (e: { code: number }) => void;
    onopen?: () => void;
    readyState?: number;
  } = {};
  class FakeWS {
    static OPEN = 1;
    readyState = 1;
    /**
     * THE URL A REAL SOCKET CARRIES, RESOLVED AND ABSOLUTE -- AND THE PAGE READS IT BACK. A browser's
     * `new WebSocket(x)` puts the resolved ws/wss URL on the object, and this page asks its own socket
     * path of it: `new URL(ws.url).pathname` is the path a closed socket GETs before retrying
     * (`onClose`, conversation.js), which is the one spelling that is right on BOTH homes -- the machine
     * builds `scheme + location.host + path` (platform.js) and the relay's client puts the machine's own
     * prefix back (`machinePath`, platform.relay.js: "THE URL IS ABSOLUTE AND IT CARRIES THE PAGE OWN
     * NAME").
     *
     * DISCARDED IT IS NOT A MISSING COURTESY: the read throws `Invalid URL: 'undefined'` from inside the
     * page's own onclose, so the failure names a socket's URL rather than anything the test was about.
     */
    url: string;
    onmessage?: (e: { data: string | Blob }) => void;
    onclose?: (e: { code: number }) => void;
    onopen?: () => void;
    constructor(url: string) {
      // RESOLVED THE WAY A BROWSER RESOLVES IT: `new WebSocket("/session/x/ws")` is legal and lands on
      // `ws://<host>/session/x/ws`, so a path is resolved against this page's own address and an absolute URL
      // is kept as it is.
      this.url =
        new URL(url, (fakeloc.protocol === "https:" ? "wss:" : "ws:") + "//" + fakeloc.host)
          .href;
      sock = this;
      built++;
      made.push(this);
    }
    addEventListener(): void {}
    send(frame: string): void {
      sent.push(frame);
    }
    /**
     * THE PAGE'S OWN CLOSE, RECORDED (card t20261101-013054-4075). A page that rebuilds its exchange must let go
     * of the one it is leaving: the relay gives a device THREE client sockets (since 2026-11-08) and closes the
     * fourth tab (`relay/protocol.ts` `MAX_CLIENT_SOCKETS_PER_DEVICE`), so a superseded exchange left open is this
     * tab spending another tab's socket - which is invisible unless the rig counts the closes.
     */
    closed = false;
    close(): void {
      this.closed = true;
      this.readyState = 3;
    }
  }
  // THE POLLS, faked. The page fetches /workspaces for the panel and /session/<id>/apps for the tab strip; until
  // now both reached the REAL global and tried 127.0.0.1:1 on every runPage() — an actual network attempt in
  // a unit test, invisible only because a failed poll is caught and ignored. Faking it also makes the strip
  // and the panel testable at all, since a tab only exists once a poll has returned one.
  const starts: unknown[] = [];
  /** Every GET of the session list this page made, in order: what a patching frame must not add to. */
  const reads: string[] = [];
  /**
   * EVERY `POST /session/<id>/open` THIS LOAD ISSUED, in order, by id.
   *
   * THE COUNT IS THE PROPERTY a switch is asserted on (`client/panel.js` `panelOpen`): a closed row that
   * is pressed asks the machine ONCE, and a running row asks NOTHING — the request that must not happen
   * is invisible in any assertion about what came back.
   */
  const opens: string[] = [];
  /** Every `GET /session/<id>/apps` this load made, by id, in order -- one per redraw of the tab strip. */
  const appReads: string[] = [];
  /** Every ask the door's own exchange was made with, in order: `challenge` then `session`, or neither. */
  const renewals: string[] = [];
  const fetchFake = async (
    url: string,
    init?: { method?: string; headers?: Record<string, string> },
  ): Promise<Record<string, unknown>> => {
    // THE QUESTION A CLOSED SOCKET ASKS: a plain GET of the socket's own path (loombot/routes.ts answers 404
    // for a workspace that is not registered, 426 for one that is).
    if (url.endsWith("/ws")) {
      probes.push(url);
      const answered = typeof opts.probe === "function" ? opts.probe(probes.length) : opts.probe;
      if (answered === "unreachable") return Promise.reject(new TypeError("Failed to fetch"));
      return Promise.resolve({
        status: answered ?? 426,
        ok: false,
        text: () => Promise.resolve(answered === 401 ? GUARD_401 : ""),
      });
    }
    // A PASTE: the page POSTs the file's bytes and gets a chip back, or the refusal it shows.
    if (url.endsWith("/upload") && init?.method === "POST") {
      const name = decodeURIComponent(init.headers?.["x-loom-name"] ?? "");
      uploads.push(name);
      // THE BYTES STAY IN THE AIR UNTIL THE TEST SAYS SO (`uploadGate`): the press's ceiling covers the upload
      // phase too, and holding the bytes is the only way to see it spend that part of the number.
      if (opts.uploadGate) await opts.uploadGate;
      const n = uploads.length;
      // THE LINK FAILING (card t20261025-064420-a7dd): no answer at all, which the page must say with its
      // own reason word rather than leave to the browser's "Failed to fetch".
      const thrown = opts.uploadThrows?.(name, n);
      if (thrown) return Promise.reject(new TypeError(thrown));
      // THE ANSWER IS TEXT OFF THE WIRE, AND THE PAGE READS IT AS TEXT FIRST (card t20261027-042210-28cd):
      // `json()` alone threw the words of a non-JSON answer away, which is how the guard's own 401 came out
      // as "did not get a readable answer from the machine". Every answer below therefore carries both.
      // THE GUARD'S OWN REFUSAL: a session that has run out answers a POST in text, and never reaches a route.
      if (opts.uploadStale !== undefined && n <= opts.uploadStale) {
        return Promise.resolve({
          status: 401,
          ok: false,
          text: () => Promise.resolve(opts.uploadStaleText ?? GUARD_401),
          json: () => Promise.reject(new SyntaxError("Unexpected token in JSON")),
        });
      }
      // AND THE ANSWER NOT BEING A REFUSAL THIS PAGE CAN READ: a bare 500 in text, an edge's error page,
      // an older machine's 404.
      if (opts.uploadText !== undefined) {
        return Promise.resolve({
          status: opts.uploadStatus ?? 500,
          ok: false,
          text: () => Promise.resolve(opts.uploadText as string),
          json: () => Promise.reject(new SyntaxError("Unexpected token in JSON")),
        });
      }
      const chip = opts.upload?.(name, n) ??
        { ok: true, id: `up${n}.png`, kind: "image", name, size: 70 };
      return Promise.resolve({
        status: 200,
        ok: true,
        text: () => Promise.resolve(JSON.stringify(chip)),
        json: () => Promise.resolve(chip),
      });
    }
    // THE DOOR'S OWN TWO EXCHANGES, so a renewal can SUCCEED in this rig (card t20261027-042210-28cd):
    // `client/device.js` `signIn` and nothing else is what the real page does with a 401 that has a device
    // key behind it, and both halves of it are plain JSON. What is NOT faked is the signature: the module
    // really signs, because a rig that stubbed that would be testing its own stub.
    if (url === "/pairing/challenge" && init?.method === "POST") {
      renewals.push("challenge");
      return Promise.resolve({
        status: 200,
        ok: true,
        json: () => Promise.resolve({ nonce: "the-rigs-nonce" }),
      });
    }
    if (url === "/pairing/session" && init?.method === "POST") {
      renewals.push("session");
      return Promise.resolve({
        status: 200,
        ok: true,
        json: () => Promise.resolve({ ok: true }),
      });
    }
    // THE FIRST REQUEST OF A SESSION, when a test asks for one: what comes back decides which of the two
    // first-message paths the page takes — `held: true` is THIS machine's answer (hold the row and let the
    // ordinary send carry the words with the pictures), and no `held` at all is an OLDER machine, which has
    // already delivered the text and leaves the pictures to the composer.
    if (url === "/apis/sessions" && init?.method === "POST") {
      (starts as unknown[]).push(JSON.parse((init as { body?: string }).body ?? "{}"));
      return Promise.resolve({ status: 200, ok: true, json: () => Promise.resolve(opts.started) });
    }
    // START A SESSION FROM A SWITCH: the route a press on a CLOSED row asks (card t20261024-035214-0959),
    // which is the one request this page makes that no other test in this rig has ever made.
    const openOf = /^\/session\/([^/]+)\/open$/.exec(url);
    if (openOf && init?.method === "POST") {
      const id = decodeURIComponent(openOf[1]);
      opens.push(id);
      // THE WIRE FAILED: no answer at all, which the page must say rather than leave as a mute press.
      const thrown = opts.openThrows?.(id);
      if (thrown) return Promise.reject(new TypeError(thrown));
      // THE MACHINE REFUSED: the status and the body are the machine's own, and text() is what the page
      // reads first (panelOpen says the body before it tries any JSON).
      const refused = opts.openRefused?.(id);
      if (refused) {
        return Promise.resolve({
          status: refused.status,
          ok: false,
          text: () => Promise.resolve(refused.body),
          json: () => Promise.reject(new SyntaxError("Unexpected token in JSON")),
        });
      }
      return Promise.resolve({
        status: 200,
        ok: true,
        json: () =>
          Promise.resolve({
            ok: true,
            row: (() => {
              const answered = opts.open?.(id);
              return answered ? { ...answered, state: stateWord(answered) } : answered;
            })(),
          }),
      });
    }
    // EVERY READ OF THE SESSION LIST, so a test can say that a frame cost ZERO of them - which is the
    // property the frames carrying their rows exist for (client/panel.js applyRow).
    if (url === "/apis/sessions") reads.push(url);
    const appsOf = /^\/session\/([^/]+)\/apps$/.exec(url);
    // EVERY READ OF A SESSION'S TAB STRIP, by id: what a page must not do twice for a session the machine has
    // already refused (card t20261106-181205-staletab).
    if (appsOf) appReads.push(decodeURIComponent(appsOf[1]));
    if (appsOf && opts.appsDelay) {
      const ms = opts.appsDelay(decodeURIComponent(appsOf[1]));
      if (ms > 0) await new Promise((r) => setTimeout(r, ms));
    }
    // A REFUSAL OF THE TAB STRIP (card t20261106-181205-staletab): the machine's status and body, with both
    // readers, because loombot's own 404 is JSON (`{ok:false, reason:"no such session: <id>"}`) and the
    // guard's 401 is text/plain. The page must treat the STATUS as the answer either way.
    const refusedApps = appsOf ? opts.appsRefused?.(decodeURIComponent(appsOf[1])) : undefined;
    if (refusedApps) {
      return Promise.resolve({
        status: refusedApps.status,
        ok: false,
        text: () => Promise.resolve(refusedApps.body),
        json: () => Promise.resolve(JSON.parse(refusedApps.body)),
      });
    }
    const none = appsOf ? (opts.appsNone ?? []).includes(decodeURIComponent(appsOf[1])) : false;
    return Promise.resolve({
      status: 200,
      ok: true,
      json: () =>
        Promise.resolve(
          url.endsWith("/apps")
            ? { ok: true, apps: none ? [] : (opts.apps ?? []) }
            : url === "/apis/sessions" && opts.workspaces
            // **EVERY ROW THIS RIG SERVES CARRIES THE STATE WORD** (card t20261104-060017-0253): a machine's row
            // says `state` now, not `status`, and a test that hands this rig the OLD fields gets them translated
            // here - once, for every test - rather than 40 assertions being rewritten to speak a fixture's
            // vocabulary. `stalled` is `parked`, a turn in flight is `busy`, and no worker is `closed`.
            ? opts.workspaces.map((row) => ({
              ...row,
              state: "state" in row ? row.state : stateWord(row),
            }))
            : { ok: true, workspaces: [] },
        ),
    });
  };
  // Deno's own localStorage THROWS without --location, which the page survives only because every access is
  // wrapped. A real one here means the remembering can be asserted instead of merely tolerated.
  const store = opts.store ?? new Map<string, string>();
  const storage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  };
  // ── THE DRAFT'S BYTES (card t20261022-030939-c6a3). A pasted picture lives in IndexedDB until the message it
  // belongs to is SENT, and a rig without one cannot tell "the draft holds the bytes" from "the draft holds
  // nothing at all" -- which is the whole subject. As much of the API as client/draft.js uses and no more.
  //
  // EVERY ANSWER IS ON A MICROTASK, never inside the call: the page awaits these, and a fake that answered
  // synchronously would hide exactly the window `chipsLoading` exists for.
  const bytes = opts.draft ?? new Map<string, unknown>();
  // THE DEVICE KEY IS IN THE SAME STORE, under the one key `client/device.js` `read()` asks for (`self`):
  // that module and the draft never share a name, so one fake index is enough for both - and a rig WITHOUT
  // a key here is a browser that cannot sign itself back in, which is a case of its own.
  if (opts.device) bytes.set("self", opts.device);
  const requested = (fn: () => unknown) => {
    const req: Record<string, unknown> = { result: undefined };
    Promise.resolve().then(() => {
      req.result = fn();
      (req.onsuccess as (() => void) | null)?.();
    });
    return req;
  };
  const fakeIndexedDB = {
    open() {
      const db = {
        // ONE STORE, made on demand: `createObjectStore` is what the page's upgrade handler calls, and there
        // is nothing else a database here can hold.
        objectStoreNames: { contains: () => true },
        createObjectStore: () => undefined,
        close: () => undefined,
        transaction: () => ({
          objectStore: () => ({
            put: (v: unknown, k: unknown) => requested(() => void bytes.set(String(k), v)),
            get: (k: unknown) => requested(() => bytes.get(String(k))),
            delete: (k: unknown) => requested(() => void bytes.delete(String(k))),
          }),
        }),
      };
      const req: Record<string, unknown> = { result: db };
      Promise.resolve().then(() => (req.onsuccess as (() => void) | null)?.());
      return req;
    },
  };
  // AND `URL.createObjectURL`, which is how a chip's own bytes become a thumbnail with no request in it. The
  // names it hands out are recorded with the blob behind them, so a test can say WHICH bytes a picture came
  // from rather than merely that something was drawn.
  const objectUrls = new Map<string, unknown>();
  const UrlGlobal = function (u: string, base?: string) {
    return new URL(u, base);
  } as unknown as Record<string, unknown>;
  UrlGlobal.createObjectURL = (blob: unknown) => {
    // COUNTED ACROSS EVERY LOAD, not per load: two pages in one test are two loads of one browser, and a URL
    // that repeated would let a test "prove" a reload drew from the OLD page's bytes.
    const name = "blob:rig/" + ++urlCount;
    objectUrls.set(name, blob);
    return name;
  };
  UrlGlobal.revokeObjectURL = (name: string) => void objectUrls.delete(name);
  // THE WINDOW'S LISTENERS, kept.
  // window-level behaviour on this page untestable — the app menu's Escape and its click-anywhere-else
  // dismiss are two, and both are real exits a menu has to have.
  const winListeners: [string, (e: unknown) => void][] = [];
  // THE PAGE'S CLOCK WHEN A TEST MOVES IT: `now()` is the test's number, everything else about the object is
  // the real `Date` (the panel formats timestamps with `new Date(at)`). Without `opts.clock` this IS `Date`.
  const RigDate = opts.clock === undefined ? Date : class RiggedDate extends Date {
    static override now(): number {
      return opts.clock!.at;
    }
  };
  const page = new Function(
    "document",
    "location",
    "history",
    "WebSocket",
    "addEventListener",
    "innerHeight",
    "innerWidth",
    "scrollY",
    "scrollTo",
    "fetch",
    "localStorage",
    // SESSIONSTORAGE TOO, and the same Map: the reader's place is kept there rather than in
    // localStorage (it should die with the tab), and a page that reads a name the rig never injects
    // fails in a way no assertion sees -- the page's own try/catch turns a missing global into "no
    // note", which is exactly the state a test would then assert as correct.
    "sessionStorage",
    // THE DRAFT'S BYTES ARE INDEXEDDB, and the thumbnail is an object URL of them (client/draft.js). Both are
    // browser globals the page reads by name, so a rig that left them out would take the "no storage" branch
    // and assert the opposite of what shipped.
    "indexedDB",
    "URL",
    "setInterval",
    "clearInterval",
    "setTimeout",
    "frameElement",
    "parent",
    "visualViewport",
    // THE MATH PATH PARSES KATEX'S OWN OUTPUT WITH ONE: the page really calls it, so a rig without it
    // would fail at the first formula for a reason that is not the page's fault.
    "DOMParser",
    // AND THE CLOCK, SO A TEST CAN MOVE IT (`opts.clock` above). A send's ceiling is counted from the Enter
    // with `Date.now()`, and the alternative to injecting the clock is a test that waits fifteen real seconds
    // for a sentence. Absent `clock` the page gets the global `Date` itself, so nothing else changes.
    "Date",
    // THIS PAGE'S OWN WINDOW, one per run, and it is NOT a courtesy: the katex file runs in this same
    // function above the page (see pageBody), it is a UMD bundle that hands its library back through the
    // global it was given (`self.katex`), and its wrapper reads it from there. Left to resolve, `self` in a
    // `new Function` body IS Deno's globalThis, so the first test in a file left `katex` on the PROCESS and
    // the no-KaTeX test passed ALONE and failed after the other 25 -- measured. One object per load is also
    // simply what a browser does: the next page does not inherit the last one's globals. Nothing else in
    // the page reads `self`.
    "self",
    pageBody(),
  )(
    doc,
    fakeloc,
    fakeHistory,
    FakeWS,
    (type: string, fn: (e: unknown) => void) => void winListeners.push([type, fn]),
    { valueOf: () => viewportH } as unknown as number,
    opts.width ?? 1280,
    { valueOf: () => pageScrollY } as unknown as number,
    (y: number, x: number) => void scrolls.push([y, x]),
    fetchFake,
    storage,
    storage,
    fakeIndexedDB,
    UrlGlobal,
    (fn: () => void) => {
      tick = fn;
      return 1;
    },
    () => {
      tick = null;
    },
    opts.timers
      ? (fn: () => void, ms?: number) => {
        (fn as Armed).ms = ms;
        opts.timers!.push(fn as Armed);
        return 0;
      }
      : setTimeout,
    opts.frame ? new El("iframe") : null,
    parentWin,
    fakeVV,
    FakeDOMParser,
    RigDate,
    {},
  ) as PageReads;
  return {
    page,
    opens,
    address,
    log: nodes.log,
    nodes,
    /** Fire every window listener of a type, the way the browser would. */
    win: (type: string, e: unknown = {}) => {
      for (const [t, fn] of winListeners) if (t === type) fn(e);
    },
    deliver: (payload: unknown) => {
      // **A CONVERSATION FRAME NO LONGER CARRIES THE SESSION'S STATE** (card t20261104-060017-0253), and this rig
      // is where a test's fake machine is brought up to the wire: a page's status comes from the CONTROL frame, sent
      // once per transition, so a frame that still says `status`, `busy` or `stalled` gets the state frame it
      // implies delivered first. The page under it is the real page, and what these tests assert is what it DRAWS.
      const frame = payload as {
        type?: string;
        status?: string;
        busy?: boolean;
        stalled?: unknown;
      };
      if (
        frame && frame.type === "state" &&
        (frame.status !== undefined || frame.busy !== undefined || frame.stalled !== undefined)
      ) {
        const word = stateWord(frame as Record<string, unknown>);
        if (word !== "closed") {
          sock.onmessage?.({
            data: JSON.stringify({
              peer: "state",
              // THE SESSION THE PAGE IS SHOWING, from the path this rig built for it (`opts.here ?? "x"`, the same
              // expression `location.pathname` uses above) - NOT `page.here`, which the bundle does not carry out.
              session: opts.here ?? "x",
              state: word,
              // A STALL SAYS WHEN IT BEGAN, and the page draws its age from that number: the rig passes it on
              // rather than inventing a fresher one.
              since: rigSince(frame.stalled),
            }),
          });
        }
      }
      const asState = (row: Record<string, unknown>) => ({
        ...row,
        state: "state" in row ? row.state : stateWord(row),
      });
      const evented = payload as { event?: string; rows?: Record<string, unknown>[] };
      if (evented && evented.event === "sessions" && Array.isArray(evented.rows)) {
        sock.onmessage?.({
          data: JSON.stringify({ ...evented, rows: evented.rows.map(asState) }),
        });
        return;
      }
      sock.onmessage?.({ data: JSON.stringify(payload) });
    },
    /**
     * THE SAME SOCKET, DELIVERING BYTES — a state frame the machine compressed (card `f41b`), which the page
     * unwinds in `onFrame`'s binary half. A `Blob`, because that is what BOTH homes hand over by default: the
     * browser's own WebSocket, and the relay's page socket (`relay/peer_ws.ts`, whose `binaryType` is "blob").
     * Handing over a string here would test the branch that was already covered and say nothing about this one.
     */
    deliverBytes: (bytes: Uint8Array) =>
      sock.onmessage?.({ data: new Blob([bytes.buffer as ArrayBuffer]) }),
    /** The bodies of every `POST /apis/sessions` this load sent — what the picker asked the machine for. */
    starts,
    reads,
    sent,
    scrolls,
    scrollY: (y: number) => void (pageScrollY = y),
    logScroll: (e: unknown = {}) => {
      for (const [t, fn] of nodes.log.elListeners) if (t === "scroll") fn(e);
    },
    innerHeight: (h: number) => void (viewportH = h),
    dcm: (n: number) => void (documentElementH = n),
    vvTop: (n: number) => void (fakeVV.offsetTop = n),
    vvHeight: (n: number) => void (vvHeight = n),
    vv: (type: string, e: unknown = {}) => {
      for (const [t, fn] of vvListeners) if (t === type) fn(e);
    },
    vvKinds: () => [...new Set(vvListeners.map(([t]) => t))].sort(),
    body: doc.body,
    store,
    /** THE BYTES THE PAGE KEPT, by chip key (IndexedDB). A reload finds them when the caller shares `draft`. */
    bytes,
    /** Every object URL the page made and has not revoked, with the blob behind it. */
    urls: objectUrls,
    // A FRAME, with whatever else the server put in it: `sessions` carries its rows and the ids that are gone
    // (loombot/routes.ts pushClients). A frame with NEITHER is a shape this machine no longer sends - the bare
    // name was for a page older than it, and the page is served by the machine (`web_conversation_test.ts`
    // asserts the page does nothing with one).
    nudge: async (
      event: "sessions" | "apps" = "apps",
      frame: Record<string, unknown> = {},
    ) => {
      // THE ROWS A FRAME CARRIES SAY THE STATE WORD, like every other row this rig answers (`stateWord`).
      const rows = (frame as { rows?: Record<string, unknown>[] }).rows;
      sock.onmessage?.({
        data: JSON.stringify({
          event,
          ...frame,
          ...(Array.isArray(rows)
            ? { rows: rows.map((row) => ({ ...row, state: stateWord(row) })) }
            : {}),
        }),
      });
      // One macrotask drains every microtask the read chains: fetch, json, drawTabs, and the leaving note
      // openApp awaits before it swaps the frame.
      await new Promise((r) => setTimeout(r, 0));
    },
    clock: () => tick,
    focused: focusCalls,
    uploads,
    /** The door's own exchange, when the page renewed a session: `challenge`, `session`, or nothing. */
    renewals,
    closeSocket: (code = 1006) => {
      // CLOSED, as a real socket is by the time its onclose runs: a send the page tries now must not
      // reach the wire, and one that it QUEUES shows up at the next openSocket().
      sock.readyState = 3;
      sock.onclose?.({ code });
    },
    openSocket: () => sock.onopen?.(),
    sockets: () => built,
    /** Every socket this load built, in order: the first one, and whatever replaced it. */
    socketsMade: () => made,
    probes,
    appReads,
    fire: (type: string, e: unknown) => {
      for (const [t, fn] of doc.docListeners) if (t === type) fn(e);
    },
    // THE SHELL'S SIDE OF IT, and only when there is a shell: `page.parent` is how a test scrolls the
    // window the reader is really looking through, fires the event that comes with it, and reads back what
    // the page asked that window to do. Undefined for a page served directly -- there is no parent to be.
    parent: opts.frame
      ? {
        scrolls: parentScrolls,
        scrollY: (y: number) => void (parentWin.scrollY = y),
        scrollHeight: (h: number) => void (parentWin.document.body.scrollHeight = h),
        fire: (type: string) => {
          for (const [t, fn] of parentListeners) if (t === type) fn({});
        },
      }
      : undefined,
  };
}
/**
 * The row of the workspace with this id in #wslist, found by its LINK -- the panel draws one per row.
 *
 * THE LINK IS THE `.ws` SLOT, NOT CHILD ZERO (2026-12-01): a row is a grid of slots and the state column is the
 * first one, so a row's address is read off the element that carries it rather than off a position.
 */
export function panelRowEl(list: El, id: string): El | undefined {
  return list.children.find((r) => {
    if (!r.className.split(" ").includes("block")) return false;
    const link = r.children.find((c) => c.className.split(" ").includes("blockmain"));
    return link?.getAttribute("href") === "/session/" + id;
  });
}
/**
 * THE LINK OF A ROW -- the `.ws` slot, not child zero.
 *
 * A row is a grid of slots (2026-12-01): an optional state column first, then the link, then the action line. A
 * test that pressed `children[0]` was pressing whatever the caller put in the first slot.
 */
export function rowLink(list: El, id: string): El {
  const row = panelRowEl(list, id)!;
  return row.children.find((c) => c.className.split(" ").includes("blockmain"))!;
}

/** A button under an element, by its words -- what a person reads. */
export function buttonIn(e: El, words: string): El | undefined {
  for (const c of e.children) {
    if (c.tag === "button" && c.textContent === words) return c;
    const hit = buttonIn(c, words);
    if (hit) return hit;
  }
  return undefined;
}
/** Open a row's ⋯ menu the way a click does, and return the row as redrawn. */
export function openMenu(list: El, id: string): El {
  buttonIn(panelRowEl(list, id)!, "\u22ef")!.onclick!({ preventDefault: () => {} });
  return panelRowEl(list, id)!;
}

/** Every element of a given tag in the tree, depth first. */
export function byTag(root: El, tag: string): El[] {
  const out: El[] = [];
  const walkEl = (e: El) => {
    if (e.tag === tag) out.push(e);
    for (const c of e.children) walkEl(c);
  };
  walkEl(root);
  return out;
}

/**
 * THE STATE WORD A ROW IS ABOUT, from the fields a rig (or an older machine) fills in: `stalled` is `parked`, a
 * turn in flight is `busy` (`running` or `thinking` in the root's own vocabulary), no worker is `closed`, and
 * everything else is `idle`. One function, because the rig answers rows in two places - the snapshot and a
 * delivered frame - and they must say the same thing (card t20261104-060017-0253).
 */
function stateWord(row: Record<string, unknown>): string {
  // `stalled` IS AN OBJECT ON THE WIRE (`{at, text}`: when it failed and in what words) and `true` in the older
  // rows the early tests still build, so both are the same fact here.
  if (row.stalled !== undefined && row.stalled !== false && row.stalled !== null) return "parked";
  if (row.status === "closed") return "closed";
  // **THE WORD IS THE SERVER'S AND THIS RIG NO LONGER FOLDS IT** (the owner, 2026-11-28: "show the server's word,
  // delete both foldings"). It used to answer `busy` for a running or thinking root, which is the machine's half of
  // the defect: a test that delivered `status: "thinking"` was handed a frame saying `busy`, and the page then drew
  // `running` for it. `thinking` and `running` are passed through as themselves, so a test's frame says what the
  // machine would say.
  if (row.status === "running") return "running";
  if (row.status === "thinking") return "thinking";
  if (row.status === "waiting") return "waiting";
  // A ROW THAT ONLY SAYS `busy` IS A MACHINE THAT PREDATES THE WORD: the coarser of the two halves it stood for.
  if (row.busy === true) return "running";
  return "idle";
}

/**
 * THE `since` A DERIVED STATE FRAME CARRIES, and it is MONOTONIC on purpose: a page keeps only the NEWER account of
 * one state (`client/panel.js` `panelApplyState`), so two frames built in the same millisecond would make the second
 * one a no-op and the test would be asserting the first. A real machine's transitions are a tick apart.
 */
let rigStateSince = Date.now() - 1000;
function rigSince(stalled: unknown): number {
  const at = (stalled as { at?: unknown } | undefined)?.at;
  if (typeof at === "number" && at > 0) {
    rigStateSince = Math.max(rigStateSince, at);
    return at;
  }
  rigStateSince = Math.max(rigStateSince + 1, Date.now() - 1000);
  return rigStateSince;
}

/** Render one message of a given KIND through the REAL page script and return the node it produced. */
export function renderAs(kind: string, md: string, opts?: Parameters<typeof runPage>[0]): El {
  const { log, deliver } = runPage(opts);
  deliver({
    type: "state",
    items: [{ kind, blocks: [{ kind: "text", text: md }] }],
    busy: false,
  });
  return log.children[0];
}

/** Render one agent message through the REAL page script and return the node it produced. */
/** Every element with this class, anywhere under root. A table's scroll WRAPPER is the one that matters, and
 * an assertion on the parent is what shows the table is inside something that scrolls. */
export function byClass(root: El, cls: string): El[] {
  const out: El[] = [];
  const walk = (e: El) => {
    if (e.className === cls) out.push(e);
    for (const c of e.children) walk(c);
  };
  walk(root);
  return out;
}

export function renderMd(md: string, opts?: Parameters<typeof runPage>[0]): El {
  return renderAs("agent", md, opts);
}

/**
 * CODE SPANS OF ANY BACKTICK RUN, CommonMark 6.1. Reported by Xiaohu 2026-09-25: a reply holding
 * `` `x ${await read(p)}` `` -- a DOUBLE-backtick span whose content starts and ends with a backtick -- rendered
 * as fragments. Phase 1 knew only single-backtick spans (a backtick, non-backticks, a backtick), so the
 * first match was the two inner backticks around a SPACE, and the rest fell apart.
 *
 * The rule now: a run of N backticks opens, the next run of EXACTLY N closes; line endings become spaces;
 * one space is stripped from each end when both ends are spaces and the content is not all spaces; an
 * unmatched opening run is literal text and the scan resumes after it; backslash is not an escape inside.
 */
/** tag(text, children) -- the same shape notation as the precedence table above. */
export function mdShape(e: El): string {
  return e.tag === "#text" ? JSON.stringify(e.textContent) : e.tag + "(" +
    (e.textContent ? JSON.stringify(e.textContent) : "") + e.children.map(mdShape).join("") + ")";
}

/** A paragraph node as HTML, attributes limited to href: the shape the spec's examples are written in. */
export function mdHtml(e: El): string {
  const esc = (s: string) =>
    s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll(
      '"',
      "&quot;",
    );
  if (e.tag === "#text") return esc(e.textContent);
  const href = e.tag === "a" ? ' href="' + esc(e.getAttribute("href") ?? "") + '"' : "";
  return "<" + e.tag + href + ">" + (e.textContent ? esc(e.textContent) : "") +
    e.children.map(mdHtml).join("") +
    "</" + e.tag + ">";
}
/** Press a key in the input box, through the page OWN handler. Returns whether the page cancelled it. */
export function press(
  nodes: Record<string, El>,
  key: string,
  mods: { ctrl?: boolean; shift?: boolean; meta?: boolean } = {},
): boolean {
  let prevented = false;
  nodes.in.onkeydown!({
    key,
    ctrlKey: !!mods.ctrl,
    shiftKey: !!mods.shift,
    metaKey: !!mods.meta,
    altKey: false,
    preventDefault: () => {
      prevented = true;
    },
  });
  return prevented;
}

/** Every promise the page's paste chain makes (fetch, json, the chip) settled. */
export async function settled(): Promise<void> {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
}

/**
 * A paste event carrying files, as a browser fires it. `prevented` says whether the page took it.
 *
 * THE FILES CARRY REAL BYTES (2026-10-22, card t20261022-030939-c6a3): a chip is now a `Blob` in the draft
 * rather than an id from a server, so a paste of `{ name }` would be a paste of nothing -- the page could not
 * read a kind from its first bytes, there would be no size to store, and a test could not tell a draft holding
 * a picture from one holding a word. An IMAGE NAME gets the eight bytes of a PNG header, anything else a few
 * bytes of text, so `client/draft.js` `looksOf` decides about them the way it decides about a person's file.
 */
const PNG_HEAD = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
export function pasteFiles(nodes: Record<string, El>, names: string[]): { prevented: boolean } {
  const e = {
    prevented: false,
    clipboardData: {
      files: names.map((name) =>
        /[.](png|jpe?g|gif|webp)$/i.test(name)
          ? new File([PNG_HEAD], name, { type: "image/png" })
          : new File([new TextEncoder().encode("not an attachment")], name, { type: "text/plain" })
      ),
    },
    preventDefault() {
      e.prevented = true;
    },
  };
  (nodes.in as unknown as { onpaste: (e: unknown) => void }).onpaste(e);
  return e;
}
