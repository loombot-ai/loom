// The two bugs Xiaohu reported on 2026-09-21: a session resumed from disk showed no history, and a text
// selection vanished while the UI flickered. Separate causes, one report, so they are pinned together.
//
// REWORKED 2026-09-22 for d11f5de, ONE AGENT PER WORKSPACE: the ids below used to be session names typed into
// loomd, and each is now a DIRECTORY that was opened. The bug this file is about survived the redesign as a
// question — is the session opened at the file the list read? — so the tests are the same tests against the
// new model, not new ones.
//
// Every test here was checked by BREAKING the thing it is about and confirming it fails — the mutants are
// named in each test, because a guard nothing can violate is not a test.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";

import { Registry } from "../loomd/registry.ts";

import { PAGE } from "../loomd/web.ts";

import { PAGE_SCRIPT, withoutImports } from "./page_script.ts";

interface Fix {
  reg: Registry;
  /** Open a directory as a workspace, the way "open workspace" does, and return what the panel calls it. */
  open: (name: string) => Promise<{ id: string; path: string }>;
  /**
   * A SECOND Registry over the same index file — what a RESTART of loomd is, as far as the panel is
   * concerned: the index is the only thing loomd keeps of its own, so everything else about a row
   * (including its place in the order) has to be recoverable from the session's own directory.
   */
  restart: () => Registry;
  cleanup: () => Promise<void>;
}

class El {
  /** Real elements know what they ARE, and the markdown renderer's whole output is a choice of tag — a fake
   * that forgets it can only be asserted on by text, which is how a table and a paragraph look identical. */
  tag: string;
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
  /** A REAL TOOLTIP, which the page sets on a thumbnail, on the status row and on a stalled card cell.
   * Every one of those is a property assignment a real element accepts, and a fake without it throws. */
  title = "";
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
   * starts NULL, and it STAYS null now — the page no longer reads it (2026-10-02). It is kept because the
   * guard's absence is what a test asserts: nothing in the frame's document may have a listener on it.
   */
  contentDocument: null = null;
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
  /** Itself or any descendant, which is what a real `Node.contains` answers. The app menu's
   * click-anywhere-else dismiss asks it of both the button and the menu. */
  contains(other: unknown): boolean {
    if (other === this) return true;
    for (const c of this.children) if (c.contains(other)) return true;
    return false;
  }
  appendChild(c: El): El {
    this.children.push(c);
    return c;
  }
  replaceChild(nu: El, old: El): El {
    this.children[this.children.indexOf(old)] = nu;
    return old;
  }
  removeChild(c: El): El {
    this.children.splice(this.children.indexOf(c), 1);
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

  /** The page clears the frame with removeAttribute when an app disappears, and clears the open-in-a-tab
   * anchor the same way when the app folds, so the fake needs the verb a real element has — otherwise
   * those branches throw instead of being exercised. Generic, and paired with getAttribute above: both
   * go through the plain property the page assigns, so "set it then remove it" behaves as the DOM does. */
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
   * FOCUS, RECORDED RATHER THAN MODELLED. The fake has no focus model and pretending to have one would be
   * the fiction; what IS assertable is whether the page ever ASKED for the caret, and for the app panel the
   * answer has to be never — a reveal that mounted an app and stole focus would eat the next thing typed
   * into the composer. Every call lands in `focusCalls`, which `runPage` hands back.
   */
  focus(): void {
    focusCalls.push(this);
  }

  get lastChild(): El {
    return this.children[this.children.length - 1];
  }
}

/** Every element the page called focus() on, newest last. Cleared by each runPage(). */
const focusCalls: El[] = [];

function textOf(e: El): string {
  return e.textContent + e.children.map(textOf).join("");
}

/**
 * The keydown fields the page's handler reads, and nothing else — a fake event carrying more would be
 * pretending to be a KeyboardEvent.
 */
interface KeyEv {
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
interface ClickEv {
  metaKey?: boolean;
  ctrlKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
  preventDefault: () => void;
  /** The open-in-a-new-tab arrow inside a tab stops its click here, so the tab under it never sees it.
   * The fake has no bubbling, so a test that means "bubbled" calls the tab's handler itself unless this
   * was called -- which is what the browser does. */
  stopPropagation?: () => void;
}

interface Sockish {
  onmessage?: (e: { data: string }) => void;
}

function runPage(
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
      /** The app's display label, when it registered one: the tab and the panel bar show it, the URL never. */
      title?: string;
      /** How many times this app has asked to be REVEALED — loomd's own count, never reset, so a page acts
       * on it MOVING and not on its value (loomd/registered.ts, loomd/web.ts drawTabs). */
      reveal?: number;
    }[];
    /** Which workspace this load is of — the page reads it out of the path, as `HERE`. */
    here?: string;
    /** A storage that OUTLIVES the load, so a switch away and back can be tested: three loads sharing
     * one Map is what a browser does, and one runPage call cannot show it. */
    store?: Map<string, string>;
    /** What POST /a/<id>/upload answers for a pasted file of this name; the default is a chip. */
    upload?: (name: string, n: number) => Record<string, unknown>;
    /** What a plain GET of the page's own /ws path answers once its socket has closed — the question the
     * page asks before retrying. A status, or `"unreachable"` for a server that is not there (a restart). */
    probe?: number | "unreachable";
    /** When given, the page's setTimeout callbacks are COLLECTED here instead of run, so a test can see
     * whether a retry was scheduled and fire it by hand. Absent, setTimeout is the real one. */
    timers?: (() => void)[];
    /** What GET /workspaces answers (the panel poll), as registry.list() rows. Absent, the old non-array
     * answer, which the panel ignores. */
    workspaces?: Record<string, unknown>[];
    /** The viewport width the page sees as innerWidth: 1280 (a desktop) unless given. 720 and under is
     * the phone layout, where the workspace list is a drawer. */
    width?: number;
    /** What THIS window is as `innerHeight`: 800 unless given. A page inside a frame as tall as its own
     * content reads its own height here, which is the geometry `frame` exists to reproduce. */
    innerHeight?: number;
    /** THE SHELL'S WINDOW, when this load is served as a same-origin FRAME -- the relay's own structure,
     * and the only one in which the window that scrolls is SOMEBODY ELSE'S. The page then reads and writes
     * the parent's place and listens to the parent's events (PANEL_JS, readerParent): `scrollHeight` is how
     * far down the shell can be scrolled and `innerHeight` the window the reader is looking through.
     * Absent -- the default -- the page is a top document, which is what loomd serves directly. */
    frame?: { scrollY?: number; innerHeight?: number; scrollHeight?: number };
  } = {},
): {
  log: El;
  nodes: Record<string, El>;
  deliver: (payload: unknown) => void;
  sent: string[];
  body: { dataset: Record<string, string>; scrollHeight: number };
  store: Map<string, string>;
  /** Fire the page's own 3s poll and let it settle — the only way a SECOND /apps answer reaches drawTabs. */
  poll: () => Promise<void>;
  /** Every element the page asked for the caret, in order. Empty is the claim the app panel makes. */
  focused: El[];
  /** The names of the files the page UPLOADED, in order — a paste refused at the page is not in here. */
  uploads: string[];
  /** Close the current socket, as a server going away does — or, with a code, as loomd closing it does. */
  closeSocket: (code?: number) => void;
  /** Fire the CURRENT socket's onopen, as a reconnect that succeeded does -- the page flushes its queue. */
  openSocket: () => void;
  /** How many sockets the page has built: 1 at load, one more per reconnect. */
  sockets: () => number;
  /** The URLs the page fetched to ask why its socket closed. */
  probes: string[];
  /**
   * Every scrollTo the page asked for, oldest first, as [y, x]. foldApp's phone-only jump to the bottom is
   * one of these -- and so is every render that happened while the page was already at the bottom.
   */
  scrolls: [number, number][];
  /** Put the reader where they are, in px from the top: the page reads it as scrollY (see runPage). */
  scrollY: (y: number) => void;
  /** Fire the page's DOCUMENT-level listeners for one event type, as a real document would dispatch it. */
  fire: (type: string, e: unknown) => void;
  /** The same for the WINDOW's, which is where Escape and the click-anywhere-else dismiss live. */
  win: (type: string, e?: unknown) => void;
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
  let built = 0;
  const uploads: string[] = [];
  // Every frame the page put on the wire. Recorded rather than discarded so a test can assert a key chord
  // did NOT send the draft — silence is the property, and a no-op send() cannot show it.
  const sent: string[] = [];
  focusCalls.length = 0;
  // THE POLL CLOCK, faked. The page polls /workspaces and /a/<id>/apps on a 3s interval and a test cannot
  // wait three seconds — so the callback is captured and fired by hand. Everything drawTabs does on a
  // SECOND answer (a reveal, new bytes under an open app, an app that has gone) is unreachable without it,
  // and the fake also stops every runPage() leaving a real repeating timer behind the test that made it.
  let tick: (() => void) | null = null;
  const m = PAGE.match(PAGE_SCRIPT);
  assert(m, "the page has a script block");
  const nodes: Record<string, El> = {
    log: new El(),
    in: new El(),
    status: new El(),
    // THE CONTEXT READING is its own element, between the count and the end of the row (2026-10-09): the row
    // is word, then count, then ctx, and the dots between them are CSS, so a part with nothing to say
    // leaves no separator behind.
    ctx: new El(),
    // THE AGENT COUNT and its card, beside the status text (`loomd/web.ts` #statusrow).
    statusrow: new El(),
    agents: new El(),
    agentcount: new El(),
    agentcard: new El(),
    // THE APP PANEL. getElementById returns undefined for anything missing here, so an element the page
    // uses unconditionally — appframe has its src assigned — must exist or the whole script throws before
    // a single test runs. (The panel's bar -- appname, appopen, appfold -- is gone: 2026-09-26.)
    tabs: new El(),
    app: new El(),
    appframe: new El(),
    appgrip: new El(),
    // THE COMPOSER'S ATTACHMENT CHIPS and its refusal line (a paste that was not attached).
    chips: new El(),
    composermsg: new El(),
    // THE TOP ROW (loomd/web.ts #top): the list control and its attention badge, which ships hidden; where
    // you are (phone only, by CSS); the app's open-in-a-new-tab link and its close button.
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
    appopen: new El("a"),
    appclose: new El("button"),
    // THE WORKSPACE LIST and the phone drawer's scrim, which the page wires at load.
    panel: new El(),
    scrim: new El(),
    // THE LIST ITSELF, which drawPanel fills from the /workspaces answer -- and where each row's ⋯ menu,
    // and so 'Interrupt', lives.
    wslist: new El(),
  };
  const doc = {
    getElementById: (id: string) => nodes[id],
    createElement: (t: string) => new El(t),
    // The panel's click-anywhere-else dismiss registers here AT LOAD, so this must exist for the same
    // reason `appframe` does: one missing member and the whole script throws before a test runs. Recorded
    // rather than dropped, so a test in this file could fire one if it ever needs to.
    docListeners: [] as [string, (e: unknown) => void][],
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
  // THE SHELL'S WINDOW, when this page is a FRAME in one (opts.frame). It is a window only in the parts
  // the page touches: where it is scrolled to, how tall the window is, how far down its document goes, the
  // scrolls it is asked for, and its scroll events. Absent, the page is a top document and reads its own
  // (PANEL_JS, readerParent).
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
  let sock: Sockish & {
    onclose?: (e: { code: number }) => void;
    onopen?: () => void;
    readyState?: number;
  } = {};
  class FakeWS {
    static OPEN = 1;
    readyState = 1;
    onmessage?: (e: { data: string }) => void;
    onclose?: (e: { code: number }) => void;
    onopen?: () => void;
    constructor(_url: string) {
      sock = this;
      built++;
    }
    addEventListener(): void {}
    send(frame: string): void {
      sent.push(frame);
    }
  }
  // THE POLLS, faked. The page fetches /workspaces for the panel and /a/<id>/apps for the tab strip; until
  // now both reached the REAL global and tried 127.0.0.1:1 on every runPage() — an actual network attempt in
  // a unit test, invisible only because a failed poll is caught and ignored. Faking it also makes the strip
  // and the panel testable at all, since a tab only exists once a poll has returned one.
  const fetchFake = (url: string, init?: { method?: string; headers?: Record<string, string> }) => {
    // THE QUESTION A CLOSED SOCKET ASKS: a plain GET of the socket's own path (loomd/routes.ts answers 404
    // for a workspace that is not registered, 426 for one that is).
    if (url.endsWith("/ws")) {
      probes.push(url);
      if (opts.probe === "unreachable") return Promise.reject(new TypeError("Failed to fetch"));
      return Promise.resolve({
        status: opts.probe ?? 426,
        ok: false,
        text: () => Promise.resolve(""),
      });
    }
    // A PASTE: the page POSTs the file's bytes and gets a chip back, or the refusal it shows.
    if (url.endsWith("/upload") && init?.method === "POST") {
      const name = decodeURIComponent(init.headers?.["x-loom-name"] ?? "");
      uploads.push(name);
      const n = uploads.length;
      return Promise.resolve({
        json: () =>
          Promise.resolve(
            opts.upload?.(name, n) ?? { ok: true, id: `up${n}.png`, kind: "image", name, size: 70 },
          ),
      });
    }
    return Promise.resolve({
      status: 200,
      ok: true,
      json: () =>
        Promise.resolve(
          url.endsWith("/apps")
            ? { ok: true, apps: opts.apps ?? [] }
            : url === "/sessions" && opts.workspaces
            ? opts.workspaces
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
  // THE WINDOW'S LISTENERS, kept. They used to be dropped on the floor (`() => {}`), which made every
  // window-level behaviour on this page untestable — the app menu's Escape and its click-anywhere-else
  // dismiss are two, and both are real exits a menu has to have.
  const winListeners: [string, (e: unknown) => void][] = [];
  new Function(
    "document",
    "location",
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
    "setInterval",
    "clearInterval",
    "setTimeout",
    "frameElement",
    "parent",
    withoutImports(m[1]),
  )(
    doc,
    { pathname: "/a/" + (opts.here ?? "x"), host: "127.0.0.1:1", origin: "http://127.0.0.1:1" },
    FakeWS,
    (type: string, fn: (e: unknown) => void) => void winListeners.push([type, fn]),
    opts.innerHeight ?? 800,
    opts.width ?? 1280,
    { valueOf: () => pageScrollY } as unknown as number,
    (y: number, x: number) => void scrolls.push([y, x]),
    fetchFake,
    storage,
    storage,
    (fn: () => void) => {
      tick = fn;
      return 1;
    },
    () => {
      tick = null;
    },
    opts.timers
      ? (fn: () => void) => {
        opts.timers!.push(fn);
        return 0;
      }
      : setTimeout,
    opts.frame ? new El("iframe") : null,
    parentWin,
  );
  return {
    log: nodes.log,
    nodes,
    /** Fire every window listener of a type, the way the browser would. */
    win: (type: string, e: unknown = {}) => {
      for (const [t, fn] of winListeners) if (t === type) fn(e);
    },
    deliver: (payload: unknown) => sock.onmessage?.({ data: JSON.stringify(payload) }),
    sent,
    scrolls,
    scrollY: (y: number) => void (pageScrollY = y),
    body: doc.body,
    store,
    poll: async () => {
      assert(tick, "the page installed a poll clock at load");
      tick();
      // One macrotask drains every microtask the poll chains: fetch, json, drawTabs, and the leaving note
      // openApp awaits before it swaps the frame.
      await new Promise((r) => setTimeout(r, 0));
    },
    focused: focusCalls,
    uploads,
    closeSocket: (code = 1006) => {
      // CLOSED, as a real socket is by the time its onclose runs: a send the page tries now must not
      // reach the wire, and one that it QUEUES shows up at the next openSocket().
      sock.readyState = 3;
      sock.onclose?.({ code });
    },
    openSocket: () => sock.onopen?.(),
    sockets: () => built,
    probes,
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
 * CODE SPANS OF ANY BACKTICK RUN, CommonMark 6.1. Reported by Xiaohu 2026-09-25: a reply holding
 * `` `x ${attach(p)}` `` -- a DOUBLE-backtick span whose content starts and ends with a backtick -- rendered
 * as fragments. Phase 1 knew only single-backtick spans (a backtick, non-backticks, a backtick), so the
 * first match was the two inner backticks around a SPACE, and the rest fell apart.
 *
 * The rule now: a run of N backticks opens, the next run of EXACTLY N closes; line endings become spaces;
 * one space is stripped from each end when both ends are spaces and the content is not all spaces; an
 * unmatched opening run is literal text and the scan resumes after it; backslash is not an escape inside.
 */
/** tag(text, children) -- the same shape notation as the precedence table above. */
function mdShape(e: El): string {
  return e.tag === "#text" ? JSON.stringify(e.textContent) : e.tag + "(" +
    (e.textContent ? JSON.stringify(e.textContent) : "") + e.children.map(mdShape).join("") + ")";
}

/** A paragraph node as HTML, attributes limited to href: the shape the spec's examples are written in. */
function mdHtml(e: El): string {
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
/**
 * OPEN IN A NEW TAB is ONE link at the top row's right end, before x, and no tab carries an arrow any more
 * (unified-panels, Xiaohu 2026-09-27: "remove the per-app open-in-tab button"). It has to live in loomd's own
 * page: the app frame is sandboxed without allow-popups, so from inside an app a target=_blank click opens
 * nothing (measured 2026-09-24). A REAL LINK -- target=_blank, rel=noopener, a real href -- so cmd-click and
 * middle-click work and following it needs no script; the href is appUrl of the app ON SCREEN (the same
 * function the frame uses, trailing slash and encoded id), and there is none while nothing is.
 *
 * MUTANTS, each confirmed to fail here: markTabs not writing the href (open, switch); the removeAttribute
 * branch dropped (a closed panel keeps an href); the href built without appUrl (no trailing slash, no
 * encoding); the per-tab arrow restored; the link's mousedown not cancelled.
 */
Deno.test("web top row: open-in-a-new-tab is one real link to the app on screen, hide beside it, and no tab carries an arrow", async () => {
  // THE BAR IS GONE: inside the panel, only the grip comes before the frame.
  const panel = PAGE.slice(PAGE.indexOf('<div id="app"'), PAGE.indexOf('<iframe id="appframe"'));
  assertEquals(
    panel.replace(/<!--[\s\S]*?-->/g, "").replace(/\s+/g, ""),
    '<divid="app"aria-label="apppanel"><divid="appgrip"></div>',
    "no bar between the panel's top and its frame",
  );
  // THE MARKUP. The top row carries the list control and ONE app control; the apps and the two actions are in
  // that control's menu, which sits at the END of the body so document order paints it over the app panel
  // (no z-index anywhere on this page — tests/web_test.ts asserts the zero).
  const top = PAGE.slice(PAGE.indexOf('<div id="top">'), PAGE.indexOf('<div id="log">'))
    .replace(/<!--[\s\S]*?-->/g, "");
  const atTop = (id: string) => top.indexOf('id="' + id + '"');
  assert(
    atTop("menu") >= 0 && atTop("menu") < atTop("appmenubtn"),
    "the list control is at the left end",
  );
  assert(atTop("tabs") < 0 && atTop("appmenu") < 0, "the apps and their menu are NOT in the row");
  assertStringIncludes(
    top,
    '<button id="appmenubtn" class="topbtn" type="button" aria-haspopup="true" aria-expanded="false"',
    "a real button that says it owns a menu, and whether it is open",
  );
  // THE MENU, in this order: the apps, a rule, then the two things you can do to the one on screen.
  const menu = PAGE.slice(PAGE.indexOf('<div id="appmenu"'), PAGE.indexOf('<script type="module">'))
    .replace(/<!--[\s\S]*?-->/g, "");
  const at = (id: string) => menu.indexOf('id="' + id + '"');
  assert(at("tabs") >= 0, "the apps are in the menu");
  assert(
    at("tabs") < at("appmenusep") && at("appmenusep") < at("appclose") &&
      at("appclose") < at("appopen"),
    "apps, then a rule, then Hide, then Open in Tab",
  );
  // AND THE MENU IS AFTER THE APP PANEL, which is the whole reason it needs no z-index.
  assert(
    PAGE.indexOf('<div id="app"') < PAGE.indexOf('<div id="appmenu"'),
    "the menu comes after #app, so it paints over it by document order",
  );
  assertStringIncludes(
    menu,
    '<a id="appopen" class="appitem" role="menuitem" target="_blank" rel="noopener" title="Open the app in a new browser tab"',
    "a real link to a new browser tab, with no window.opener onto this page",
  );
  assertStringIncludes(menu, 'aria-label="Open the app in a new browser tab">Open in Tab</a>');
  assertStringIncludes(
    menu,
    '<button id="appclose" class="appitem" type="button" role="menuitem" title="Hide the panel (the app keeps running)" aria-label="Hide the panel (the app keeps running)">Hide</button>',
    "a real button, labelled for the mouse and a screen reader -- and labelled HIDE, because foldApp keeps the app running and connected",
  );
  // MUTANT: the old "Close the app" / multiplication-sign button back in web.ts. It never closed anything.
  assert(!menu.includes("Close the app"), "the button does not claim to close the app");

  const apps = [
    { id: "example-ttt@player", name: "example-ttt", agent: "player", player: true, viewers: 0 },
    { name: "viewer", player: true, viewers: 1 },
  ];
  const { nodes, body, poll, focused } = runPage({ apps });
  await new Promise((r) => setTimeout(r, 0));
  const tabs = () => nodes.tabs.children;
  const href = () => nodes.appopen.getAttribute("href");
  const arrows = () => tabs().map((t) => t.children.filter((c) => c.className === "open").length);
  assertEquals(href(), null, "nothing on screen: nowhere to go");
  let cancelled = false;
  nodes.appopen.onmousedown!({ preventDefault: () => void (cancelled = true) });
  assert(cancelled, "a press on it does not move focus off the composer");
  // ITS CLICK SHUTS THE MENU AND NOTHING ELSE. It exists so that coming back to this tab does not find the
  // menu hanging open; what it must NOT do is cancel the navigation, so it never calls preventDefault -- the
  // default (a new browser tab) is the whole point of the control.
  let navCancelled = false;
  nodes.appopen.onclick!({ preventDefault: () => void (navCancelled = true) });
  assert(!navCancelled, "its click is the browser's: nothing cancels the new tab");

  tabs()[0].onclick!({ preventDefault: () => {} });
  assertEquals(
    href(),
    "/a/x/app/example-ttt%40player/",
    "the app on screen, encoded, with its slash",
  );
  assertEquals(arrows(), [0, 0], "no tab carries an arrow");
  tabs()[1].onclick!({ preventDefault: () => {} });
  await new Promise((r) => setTimeout(r, 0));
  assertEquals(href(), "/a/x/app/viewer/", "it follows a switch");
  await poll();
  assertEquals(href(), "/a/x/app/viewer/", "and survives the redraw");
  assertEquals(arrows(), [0, 0]);
  nodes.appclose.onclick!({ preventDefault: () => {} });
  assertEquals(href(), null, "closed: no href pointing at an app that is not on screen");
  tabs()[1].onclick!({ preventDefault: () => {} });
  assertEquals(href(), "/a/x/app/viewer/");
  apps.splice(1, 1);
  await poll();
  assertEquals(body.dataset.app, "off", "the app went away, and the panel with it");
  assertEquals(href(), null, "and so did the link");
  assertEquals(focused, [], "no part of this ever asked for the caret");
});
