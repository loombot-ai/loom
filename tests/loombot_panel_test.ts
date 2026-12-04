// The workspace PANEL and the OPEN-WORKDIR picker, driven the way a browser drives them.
//
// Both live in template literals (`PANEL_JS` in web.ts, the `PICKER` script in serve.ts), so `deno check`
// does not see them: a typo there ships. These tests parse each script and RUN it against a hand-rolled
// DOM, which is the only way a unit test can say anything about a page — and the real browser check that
// went with this change is recorded in the commit message, because Playwright is not part of the suite.
import { assert, assertEquals, assertNotEquals, assertStringIncludes } from "@std/assert";
import { PAGE, SHELL_CSS } from "../loombot/web.ts";
// **THE PANEL DRAWS WITH SHAPES FROM THE SHARED SHEET** (2026-12-03): its own sheet is the placements; a claim
// about a class the panel draws asks the sheet the page actually loads, which is SHELL_CSS.
const PANEL_CSS = SHELL_CSS;
import { parseLoombotArgv, serveRegistry, sessionOptionsFor } from "../loombot/serve.ts";
import { Registry } from "../loombot/registry.ts";
import { join } from "@std/path";
import { appendSession, readName } from "../loom/sessions.ts";
import { existsSync } from "@std/fs";
import { AUTH, sessionCookie } from "./authed.ts";
import { PANEL_JS, servedScript, SESSION_JS } from "./page_script.ts";
import { DEFAULT_MAX_CONTEXT } from "../loom/worker/rollout.ts";
import { clearProviderRegistry, writeConfig } from "../loom/providers/config.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";
/**
 * Enough DOM for the panel and the picker: elements with children, text and the handful of properties
 * these scripts touch. Deliberately not a DOM implementation — `document` is not global in Deno, and the
 * point is to observe what the script BUILT, not to emulate a browser.
 */
function fakeDom() {
  /**
   * What a document-level handler is handed: the click-away only reads `target`, and the document's Esc
   * handlers (the drawer's, the settings form's) read `key`. The rename dialog has none any more: it is not
   * dismissed by a key at all.
   */
  type Ev = {
    target?: El | null;
    key?: string;
    keyCode?: number;
    isComposing?: boolean;
    preventDefault?: () => void;
  };
  type El = {
    tag: string;
    className: string;
    /** The property a real element mirrors from its `id` attribute (see `setAttribute` below). */
    id?: string;
    /** A real element always has one; the sheet's shut reads it (the press mark comes off the door). */
    classList: {
      contains: (c: string) => boolean;
      add: (...cs: string[]) => void;
      remove: (...cs: string[]) => void;
    };
    /** Set by appendChild, because the dismiss handler walks UP from what was clicked. */
    parentNode: El | null;
    textContent: string;
    title: string;
    href: string;
    /** What a [hidden] element is drawn by: the welcome's list card is one, and one test reads it back. */
    hidden?: boolean;
    children: El[];
    onclick?: (e?: unknown) => void;
    onmousedown?: (e: { target?: unknown; preventDefault: () => void }) => void;
    /** The rename dialog's own two: what you type, and Enter or Escape. */
    oninput?: (e?: unknown) => void;
    onkeydown?: (e: {
      key?: string;
      keyCode?: number;
      isComposing?: boolean;
      preventDefault: () => void;
    }) => void;
    onsubmit?: (e: { preventDefault: () => void }) => void;
    value: string;
    /** Set by the page on a control it has disabled while something is in flight. */
    disabled?: boolean;
    /**
     * FOCUS AND SELECTION, which the rename dialog asks for a tick after it opens. A rig records the ask
     * rather than moving focus, which is all a fake can honestly mean by it.
     */
    focus?: () => void;
    select?: () => void;
    /** Assigned by the page to the row's strip (client/panel.js): a focus that arrives by any other route than
     *  a press is handed to the row's real link, so nothing can hold the focus inside an aria-hidden subtree. */
    onfocus?: () => void;
    appendChild: (c: El) => void;
    /** AND REAL ELEMENTS HAVE THIS, which the composer form's submit refusal asks for (b2ed9b6): the
     * page forbids inline handlers, so the module adds its listener with addEventListener, and a rig
     * element without the API fails the suite for the wrong reason - the API missing - instead of the
     * right one. Recorded, the way every other handler on this fake is, so a test can drive it later. */
    addEventListener?: (type: string, fn: (e?: unknown) => void) => void;
    /**
     * THE TWO THAT REORDER AND REMOVE, which the panel's patch needs and a browser always had: a redraw that
     * only ever appended could not show a row leaving, and one that only ever emptied and rebuilt is the cost
     * this patch exists to remove (client/panel.js panelReconcile).
     */
    insertBefore: (c: El, ref: El | null) => El;
    removeChild: (c: El) => El;
    text: () => string;
    /** Attributes, because the collapse is one attribute on the panel and aria-expanded is another. */
    setAttribute: (k: string, v: string) => void;
    getAttribute: (k: string) => string | null;
    /** On <body>: where the list's drawer and column state live (`client/panel.js`), as in the real DOM. */
    dataset: Record<string, string>;
    /**
     * What a browser would answer for this element's box, and ZERO unless a test sets it. Nothing here is
     * laid out, and the one guard that reads a box -- a press aimed at the NEXT row's dots -- is written to
     * be a no-op at zero, which is what keeps every other test in this file measuring what it measured
     * before. A test that sets one is faking GEOMETRY, and says so where it does.
     */
    rect: {
      left: number;
      top: number;
      right: number;
      bottom: number;
      width: number;
      height: number;
    };
    getBoundingClientRect: () => El["rect"];
    /**
     * **A FORM'S OWN SUBMIT, which a real `<form>` has and the account row's confirm uses** (2026-11-28,
     * `client/panel.js` `acctConfirm`: the card's action submits the row's form). Recorded like every other
     * handler here - a test replaces it with a counter, which is how "one POST" is counted.
     */
    submit: () => void;
    /**
     * AND ONE DESCENDANT QUERY BY CLASS OR ID, which a real element has and the account row's press uses
     * (`acctBusy`/`acctTake` read the press's own `.acctlabel` and `.accticon`). The same rule the fake's
     * `addEventListener` follows: a missing API must not be what makes a rig fail.
     */
    querySelector: (selector: string) => El | null;
  };
  const make = (tag: string): El => {
    const attrs = new Map<string, string>();
    // `textContent` is a real accessor, not a field: setting it to "" is how both scripts CLEAR a container
    // before a redraw, and a plain property would leave the children behind — the panel would grow by one
    // copy every redraw. A fake that cannot reproduce that could not have caught it.
    let own = "";
    // `href` IS AN ATTRIBUTE IN A REAL DOM: assigning the property sets the content attribute, and the
    // panel's link walk reads that attribute back (`getAttribute("href")`, client/panel.js) to tell "you chose
    // a workspace" from "you pressed the row's dots". A plain field would make the walk find nothing and the
    // drawer never close -- which is what the test below found.
    let hrefValue = "";
    const el: El = {
      tag,
      className: "",
      parentNode: null,
      get textContent() {
        return own;
      },
      set textContent(t: string) {
        own = t;
        el.children.length = 0;
      },
      title: "",
      get href() {
        return hrefValue;
      },
      set href(v: string) {
        hrefValue = v;
        attrs.set("href", v);
      },
      value: "",
      focus: () => {},
      select: () => {},
      children: [],
      dataset: {},
      addEventListener(_type: string, _fn: (e?: unknown) => void) {
        // RECORDED, NOT FIRED: the submit refusal the composer form installs (b2ed9b6) is not under test
        // here - what this rig owes the page is the API a real element always has, so the script runs to
        // the end and the tests observe what it BUILT.
      },
      appendChild(c: El) {
        el.children.push(c);
        c.parentNode = el;
      },
      insertBefore(c: El, ref: El | null) {
        const at = ref === null ? -1 : el.children.indexOf(ref);
        el.children.splice(at < 0 ? el.children.length : at, 0, c);
        return c;
      },
      removeChild(c: El) {
        el.children.splice(el.children.indexOf(c), 1);
        return c;
      },
      // Text as a person would read it: the node's own, plus everything under it.
      text: () => own + el.children.map((c) => c.text()).join(" "),
      setAttribute(k: string, v: string) {
        attrs.set(k, v);
        // **`id` IS BOTH**, in a real DOM: the content attribute and the property are the same fact, and the
        // panel reads the PROPERTY where it names a form (`form.id !== "acctline"`, client/panel.js). A fake
        // that kept them apart answered `undefined` to a page that set the attribute, and a rig built on that
        // would have said the page ignores a submit it never saw.
        if (k === "id") el.id = v;
      },
      getAttribute: (k: string) => attrs.get(k) ?? null,
      // A REAL ELEMENT ALWAYS HAS ONE, and the sheet's shut reads it (it takes the press mark off the
      // settings door). Backed by `className` so the two cannot disagree, as in a DOM.
      classList: {
        contains: (c: string) => el.className.split(/\s+/).includes(c),
        add: (...cs: string[]) => {
          const cur = el.className.split(/\s+/).filter((c) => c !== "");
          for (const c of cs) if (!cur.includes(c)) cur.push(c);
          el.className = cur.join(" ");
        },
        remove: (...cs: string[]) => {
          el.className = el.className.split(/\s+/).filter((c) => c !== "" && !cs.includes(c)).join(
            " ",
          );
        },
      },
      rect: { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 },
      getBoundingClientRect: () => el.rect,
      // NOTHING HAPPENS by default: a fake form that submitted would navigate nothing, and the tests that
      // count a submit replace this with a counter of their own.
      submit: () => {},
      // `.class` or `#id`, over this element and its children, first match in document order - the two shapes
      // this page asks one element for. Anything else throws rather than answering null, which is how a fake
      // stays honest about what it can read.
      querySelector(selector: string) {
        const want = selector.trim();
        const hits = (e: El): boolean => {
          if (want.startsWith(".")) return e.className.split(/\s+/).includes(want.slice(1));
          if (want.startsWith("#")) return e.getAttribute("id") === want.slice(1);
          throw new Error("fake querySelector: a class or an id, not " + selector);
        };
        let found: El | null = null;
        const walk = (e: El): void => {
          if (found !== null) return;
          if (hits(e)) {
            found = e;
            return;
          }
          for (const c of e.children) walk(c);
        };
        walk(el);
        return found;
      },
    };
    return el;
  };
  const byId = new Map<string, El>();
  // DOCUMENT-LEVEL LISTENERS, because that is where the click-anywhere-else dismiss and the chrome's Esc
  // live. The fake has no bubbling of its own, so `fire` runs the document handlers with an event object --
  // which is exactly the phase that matters: the element's own onclick has already run by then, in the
  // browser and in these tests.
  const listeners = new Map<string, ((e: Ev) => void)[]>();
  const document = {
    createElement: make,
    // **A FRAGMENT IS A NODE THAT HOLDS CHILDREN AND IS NOT ONE** (2026-12-03): `Row` takes its action line as
    // whatever the caller hands it, and a caller with several presses hands a fragment. A fake document that
    // cannot make one is a rig that cannot run the page.
    createDocumentFragment: () => make("#fragment"),
    addEventListener(type: string, fn: (e: Ev) => void) {
      const l = listeners.get(type) ?? [];
      l.push(fn);
      listeners.set(type, l);
    },
    createTextNode: (t: string) => {
      const n = make("#text");
      n.textContent = t;
      return n;
    },
    getElementById: (id: string) => byId.get(id) ?? null,
    // THE ONE DESCENDANT QUERY THE PAGE MAKES: `closesDrawer`'s marking loop asks
    // "#panel .open.current" before it marks the link a reader just pressed, and this test DRIVES that
    // walk. Matched the way the DOM matches the compound - every class of the LAST part on the element -
    // over the fake's own roots; a shape the fake cannot read throws rather than answering [].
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
      const roots: El[] = scope.length === 0
        ? [...byId.values(), document.body]
        : [byId.get(scope[0].slice(1)) ?? make("div")].concat(
          scope[0] === "#panel" && byId.get("wslist") ? [byId.get("wslist")!] : [],
        );
      const out: El[] = [];
      const walk = (e: El): void => {
        const cls = e.className.split(/\s+/).filter((c) => c !== "");
        if (classes.every((c) => cls.includes(c))) out.push(e);
        for (const c of e.children) walk(c);
      };
      for (const r of roots) walk(r);
      return out;
    },
    /** <body> exists because the chrome writes data-drawer and data-side on it before anything is drawn. */
    body: make("body"),
  };
  const fire = (type: string, ev: El | null | Ev) => {
    const e: Ev = ev && typeof (ev as El).tag === "string"
      ? { target: ev as El }
      : { ...(ev as Ev), target: (ev as Ev)?.target ?? null };
    for (const fn of listeners.get(type) ?? []) fn(e);
  };
  return { document, byId, make, fire };
}

/**
 * WHERE A RIG SAYS IT IS. `PANEL_JS` reads `location` at LOAD since 2026-10-23, and it is the settings sheet's
 * rule: the fragment `#settings` or a settings ADDRESS opens it (`settingsWanted`), so a rig that passed no
 * location would be running the page with a name the browser always has. These rigs are not about the sheet,
 * so they stand on a session page and the sheet stays shut; `tests/settings_sheet_test.ts` is where the
 * sheet's own openings are.
 */
const AT = { href: "", pathname: "/session/s1", search: "", hash: "" };

// `running` is left OUT, so every test drawing these rows draws ONE group and counts rows without a divider
// in them; the divider has its own test below, which sets it.
const ROWS = [
  {
    id: "api",
    path: "/Users/x",
    title: "fix the parser",
    last: "and now the lexer",
    created: Date.parse("2026-10-01T09:15:00Z"),
    at: Date.parse("2026-10-01T10:00:00Z"),
    turns: 12,
    open: true,
    // THE ROW CARRIES THE STATE WORD, not a status (card t20261104-060017-0253): four words, and the snapshot a
    // page reads is where a reader with no socket gets it.
    state: "parked",
  },
  {
    id: "notes",
    path: "/Users/x",
    title: "(unnamed)",
    last: "",
    created: Date.parse("2026-10-01T09:15:01Z"),
    at: 0,
    turns: 0,
    open: false,
    state: "closed",
  },
];

/**
 * THE LINE between the running group and the closed group (Xiaohu, 2026-09-25). The server sends rows
 * running-first; drawPanel puts one separator where `running` turns false, and none when either group is
 * empty — a line under nothing is noise.
 *
 * MUTANT, confirmed to fail: the divider appended unconditionally before the first closed row (and at the
 * end) — the all-closed and all-running draws grow a line.
 */
Deno.test("panel: a line between the running and the closed workspaces, and only between two groups", () => {
  const { document, byId, make } = fakeDom();
  byId.set("wslist", make("div"));
  // `innerWidth` is a PARAMETER, not a global: Deno has no window, and the chrome PANEL_JS now carries
  // asks how wide the viewport is (onPhone) before it decides whether the list is a drawer or a column.
  const run = new Function(
    "document",
    "innerWidth",
    "location",
    PANEL_JS + "; return { drawPanel };",
  );
  const { drawPanel } = run(document, 1280, AT);
  const row = (id: string, running: boolean) => ({
    ...ROWS[0],
    id,
    open: running,
    state: running ? "idle" : "closed",
    running,
  });
  // What the list holds, in order: a row by its link, the divider as a bar.
  const drawn = () =>
    byId.get("wslist")!.children.map((n) =>
      n.className === "wsgap"
        ? "|"
        : (n.children.find((c) => c.className === "ws") as unknown as { href: string }).href.slice(
          "/session/".length,
        )
    );

  drawPanel([row("r1", true), row("r2", true), row("c1", false), row("c2", false)], "r1");
  assertEquals(drawn(), ["r1", "r2", "|", "c1", "c2"], "one line, exactly where running ends");
  drawPanel([row("r1", true), row("r2", true)], "r1");
  assertEquals(drawn(), ["r1", "r2"], "no line under a running group with nothing closed");
  drawPanel([row("c1", false), row("c2", false)], null);
  assertEquals(
    drawn(),
    ["c1", "c2"],
    "no line over a closed group with nothing running (after a restart)",
  );
  drawPanel([row("r1", true), row("c1", false)], null);
  assertEquals(drawn(), ["r1", "|", "c1"], "one of each is still two groups");
  // Quiet: the panel's own hairline variable, no colour of its own.
  // **THE RULE IS READ WHOLE, NOT BY ITS FIRST LINE** (2026-12-03): the sheets are CSS FILES, so a rule may be
  // written across several lines. What is asserted is the rule's declaration, not the line it starts on.
  const rule = prop(PANEL_CSS, ".wsgap", "border-top");
  assert(
    rule !== null && rule.includes("var(--line)") && !/#[0-9a-f]{3}/i.test(rule),
    "the line is a theme hairline: " + rule,
  );
});

Deno.test("panel: one row per workspace, the current one marked, the status legible", () => {
  const { document, byId, make } = fakeDom();
  byId.set("wslist", make("div"));
  // The script is a string in web.ts; `new Function` with the globals it uses as PARAMETERS, because
  // `document` is not global in Deno and a parameter shadows what is.
  // `innerWidth` is a PARAMETER, not a global: Deno has no window, and the chrome PANEL_JS now carries
  // asks how wide the viewport is (onPhone) before it decides whether the list is a drawer or a column.
  const run = new Function(
    "document",
    "innerWidth",
    "location",
    PANEL_JS + "; return { drawPanel };",
  );
  const { drawPanel } = run(document, 1280, AT);

  drawPanel(ROWS, "api");
  const list = byId.get("wslist")!;
  assertEquals(list.children.length, 2, "one row per workspace, no header row");
  const [api, notes] = list.children;
  assert(api.className.includes("here"), "the workspace you are IN is marked: " + api.className);
  assert(!notes.className.includes("here"), "and only that one");
  // A ROW IS A BOX holding the link and the row actions as SIBLINGS — never buttons inside the link, which
  // is what forced an e.preventDefault() on every handler in the panel this one replaced.
  // **THE LINK IS FOUND BY ITS CLASS, NOT BY ITS POSITION** (2026-12-01): a row is a grid of slots now - an optional
  // status column, the link, then the action line - so the link is `.ws` and where it sits depends on whether the
  // caller filled the status column. What the claim is about is that a row HAS a link, not that it is child zero.
  const link = (row: typeof api) => row.children.find((c) => c.className === "ws")!;
  assertEquals(
    link(api).href,
    "/session/api",
    "a row is a link, so middle-click and bookmarking work",
  );
  assertEquals(link(api).tag, "a");

  // THE NAME IS THE ROW'S TEXT, AND THE TOOLTIP IS THE LAST REQUEST (2026-10-01). What the tooltip held was
  // the DIRECTORY, which with one loombot workdir is the same string on every row and worth nothing; what
  // tells two similarly-named rows apart is when each began, on the line below.
  const text = api.text();
  assert(text.includes("fix the parser"), "the row says the session's NAME: " + text);
  assert(text.includes("parked"), "the status is a WORD, not only a colour: " + text);
  assert(text.includes("12 turns"), "and how much conversation there is: " + text);
  assertEquals(
    link(api).children[0].children[1].title,
    "and now the lexer",
    "and the tooltip says what it is doing NOW — the last request",
  );
  // ONE turn is one turn. A row reading "1 turns" is the kind of thing a person notices before they notice
  // anything else on the screen, and it was there in the first screenshot of this panel.
  drawPanel([{ ...ROWS[0], turns: 1 }], "api");
  assert(byId.get("wslist")!.text().includes("1 turn ·"), byId.get("wslist")!.text());

  // The dot carries the status as a CLASS, which is what the stylesheet colours — including `closed`,
  // whose dot is hollow because the absence of a process is not a fourth kind of alive.
  // **THE DOT IS IN THE STATUS COLUMN, WHICH IS THE ROW'S FIRST SLOT** (2026-12-01): it used to be the first child of
  // the name, inside the link; the owner's row gives the state a column of its own, outside the link, so a caller can
  // put a dot, a check or a word there. What the claim is about is the class the stylesheet colours.
  const dotClass = (row: typeof api) =>
    row.children[0].children[0].children[0].children[0].className;
  // THE PARKED DOT IS `stalled`, which is the amber this stylesheet already had for a turn that failed
  // (`web_panel_css.ts`): the state word says WHICH (`parked · waiting for 4m`), the class says how it is
  // coloured, and one word for both is how they come to disagree (card t20261104-060017-0253).
  assertEquals(dotClass(api), "dot stalled");
  assertEquals(dotClass(notes), "dot closed");

  // Redrawing REPLACES: a redraw moves every row, and appending would grow the panel forever.
  drawPanel(ROWS, "notes");
  assertEquals(byId.get("wslist")!.children.length, 2);
  assert(
    byId.get("wslist")!.children[1].className.includes("here"),
    "the mark moves with the page",
  );

  // An empty list SAYS it is empty. A blank panel reads as a broken page, and this is the state every
  // first run of loombot is in.
  drawPanel([], null);
  assert(
    byId.get("wslist")!.text().includes("no sessions yet — start one"),
    byId.get("wslist")!.text(),
  );
});

Deno.test("panel: the menu shuts when you click anywhere else", () => {
  // Xiaohu: "the drop-down should close when I click anywhere else. It doesn't do it now." A popover whose
  // only dismissal is its own trigger is one you have to remember how to close.
  const { document, byId, make, fire } = fakeDom();
  byId.set("wslist", make("div"));
  // `innerWidth` is a PARAMETER, not a global: Deno has no window, and the chrome PANEL_JS now carries
  // asks how wide the viewport is (onPhone) before it decides whether the list is a drawer or a column.
  const run = new Function(
    "document",
    "innerWidth",
    "location",
    PANEL_JS + "; return { drawPanel };",
  );
  const { drawPanel } = run(document, 1280, AT);
  drawPanel(ROWS, "api");
  const row = () => byId.get("wslist")!.children[0];
  const strip = () => row().children.find((c) => c.className.split(" ")[0] === "rowacts")!;
  const sheet = () => under(strip()).find((c) => c.className.split(" ").indexOf("sheet") >= 0);
  // BY CLASS, not by position: the strip's first child is the `.fill` anchor that makes its empty left side
  // part of the row's link, and the trigger sits after it.
  const dots = () => under(strip()).find((c) => c.className.split(" ").includes("dots"))!;

  // Nothing open: a stray click must not redraw, or every click on the page would fight the next
  // redraw for no reason.
  fire("click", row());
  assert(!sheet(), "nothing was open and nothing opened");

  const staleTrigger = dots();
  dots().onclick!();
  assert(sheet(), "the trigger opens it");
  // THE REQUEST: a click anywhere that is not the action strip shuts it. Here, the row link itself.
  fire("click", row().children[0]);
  assert(!sheet(), "clicking the row shuts the menu");

  // A click INSIDE the strip does NOT shut it -- which is what lets stop agent keep the menu open to show
  // stopping, and what keeps another row's trigger a SWITCH rather than a close.
  dots().onclick!();
  fire("click", sheet()! as unknown as Parameters<typeof fire>[1]);
  assert(sheet(), "a click inside the menu leaves it open");

  // The node that was clicked is ALREADY DETACHED by the time this handler runs, because the trigger's own
  // handler rebuilt the list. A removed subtree keeps its parents, so walking parentNode still answers
  // correctly -- this is why the handler does not use closest(), and this assertion is that reasoning.
  fire("click", staleTrigger as unknown as Parameters<typeof fire>[1]);
  assert(sheet(), "a stale node from a previous draw still reads as inside the strip");
});

Deno.test("panel: a press aimed at the NEXT row's trigger belongs to that trigger, not to the sheet over it", async () => {
  // THE SHEET HANGS OVER THE ROWS BELOW -- it is a popover and it has to be -- so the next row's dots is
  // UNDER it, and a press aimed there lands on a sheet item instead. Measured in Chrome, 2026-10-01: that is
  // how a session was DELETED from a press aimed at the row beneath the open menu. What decides it here is
  // GEOMETRY, because nothing else can tell the two presses apart: a point inside ANOTHER row's trigger box
  // is that trigger's press, whatever is painted over it.
  //
  // WOULD BREAK: delete fired by a press aimed past the sheet; a sheet item left DEAD to every press (the
  // second half presses the same item where no trigger is under it, and it must still delete); and a
  // keyboard press swallowed, which has no point to aim with (the third half -- also how every other test in
  // this file presses).
  const { document, byId, make } = fakeDom();
  for (const id of ["panel", "menu", "wsbody", "wslist", "panelmsg"]) byId.set(id, make("div"));
  const asked: string[] = [];
  const posted: string[] = [];
  const location = { href: "", search: "", pathname: "/" };
  const fetcher = (path: string, init?: RequestInit) => {
    posted.push((init?.method ?? "GET") + " " + path);
    return Promise.resolve({
      status: 200,
      json: () =>
        Promise.resolve(
          path === "/apis/sessions"
            ? ROWS
            : { ok: true, archived: "/Users/x/work/api/deleted-1.jsonl" },
        ),
    });
  };
  const run = new Function(
    "document",
    "innerWidth",
    "fetch",
    "location",
    "confirm",
    PANEL_JS + "; return { drawPanel };",
  );
  const { drawPanel } = run(document, 1280, fetcher, location, (text: string) => {
    asked.push(text);
    return true;
  });
  // THIS page's session is the row ABOVE, so the row below it is the neighbour a press can be aimed at.
  drawPanel(ROWS, "api");
  /** The action strip of row i -- looked up FRESH every time, because every draw rebuilds the rows. */
  const strip = (i: number) =>
    byId.get("wslist")!.children[i].children.find((c) => c.className.split(" ")[0] === "rowacts")!;
  const trigger = (i: number) => under(strip(i)).find((c) => c.className.includes("dots"))!;
  const open = (i: number) =>
    under(strip(i)).some((c) => c.className.split(" ").indexOf("sheet") >= 0);

  // A PRESS ON THE ITEM THE SHEET PUTS OVER THE TRIGGER BELOW -- the delete of the row above. The BOX is
  // set with the menu already OPEN, because opening it rebuilds every row (control's own doc says so) and a
  // rect set on the trigger from before that draw belongs to a node that is no longer on the page -- which
  // is exactly how the first version of this test passed the press through.
  const covered = control(() => byId.get("wslist")!.children[0], "delete")!;
  (trigger(1) as unknown as { rect: unknown }).rect = {
    left: 120,
    top: 200,
    right: 152,
    bottom: 224,
    width: 32,
    height: 24,
  };
  covered.onclick!({ clientX: 130, clientY: 210, detail: 1 });
  // The handler is synchronous on this path; the wait is so a REGRESSION is observable rather than raced.
  await new Promise((r) => setTimeout(r, 80));
  assertEquals(asked, [], "a press aimed past the sheet does not even ask the delete's question");
  assertEquals(posted, [], "and posts nothing: " + JSON.stringify(posted));
  assert(
    open(1),
    "the menu moved to the row that was aimed at, which is what pressing a trigger does",
  );
  assert(!open(0), "and the sheet that was in the way is shut");

  // THE SAME ITEM, PRESSED WHERE NO TRIGGER IS UNDER IT: an ordinary press, which must still delete. Its own
  // row's box is set again for the same reason as above, so the point being tested is a point OUTSIDE a real
  // box rather than a point on a page with no layout at all.
  const own = control(() => byId.get("wslist")!.children[1], "delete")!;
  (trigger(1) as unknown as { rect: unknown }).rect = {
    left: 120,
    top: 200,
    right: 152,
    bottom: 224,
    width: 32,
    height: 24,
  };
  own.onclick!({ clientX: 20, clientY: 20, detail: 1 });
  await new Promise((r) => setTimeout(r, 80));
  assertEquals(asked.length, 1, "an ordinary press asks");
  assertStringIncludes(
    posted.join(" "),
    "/session/notes/delete",
    "and posts the delete: " + JSON.stringify(posted),
  );

  // A KEYBOARD PRESS IS NOT A PRESS WITH A POINT: no event at all is how this file presses everywhere else,
  // and the item has to act on it. (A browser hands Enter's click a click-count of 0 as well, which is the
  // other half of the same guard.)
  const keyboard = control(() => byId.get("wslist")!.children[1], "delete")!;
  keyboard.onclick!();
  await new Promise((r) => setTimeout(r, 80));
  assertEquals(asked.length, 2, "a keyboard press on the item is the item's, and it asks");
});

/**
 * FOCUS SURVIVES THE REDRAW. Every toggle, redraw and busy flip rebuilds the rows, so the button a keyboard user
 * pressed is replaced -- and focus fell to the body: in Chrome, Enter on ⋯ opened the menu and the next Tab
 * went to the first row's link, not into the menu (2026-09-29). The new control with the same data-focus key
 * takes it back; nothing is focused that was not focused before.
 *
 * MUTANT, confirmed to fail: drawPanel without 'if (hadFocus) panelRefocus(list, hadFocus)'.
 */
Deno.test("panel: a keyboard user on ⋯ is still on it after the menu opens, and the list steals nothing", () => {
  const { document, byId, make } = fakeDom();
  const doc = document as unknown as {
    activeElement: unknown;
    createElement: (t: string) => unknown;
  };
  doc.activeElement = null;
  doc.createElement = (tag: string) => {
    const e = make(tag) as unknown as { focus: () => void };
    e.focus = () => (doc.activeElement = e);
    return e;
  };
  byId.set("wslist", make("div"));
  // `innerWidth` is a PARAMETER, not a global: Deno has no window, and the chrome PANEL_JS now carries
  // asks how wide the viewport is (onPhone) before it decides whether the list is a drawer or a column.
  const run = new Function(
    "document",
    "innerWidth",
    "location",
    PANEL_JS + "; return { drawPanel };",
  );
  const { drawPanel } = run(document, 1280, AT);
  drawPanel(ROWS, "api");
  const strip = () =>
    byId.get("wslist")!.children[0].children.find((c) => c.className.split(" ")[0] === "rowacts")!;
  const dots = () => under(strip()).find((c) => c.className.split(" ").includes("dots"))!;
  // Nothing focused in the list: a redraw leaves focus where it is (the composer, in the page).
  drawPanel(ROWS, "api");
  assertEquals(doc.activeElement, null, "a redraw focuses nothing on its own");
  (dots() as unknown as { focus: () => void }).focus();
  const before = dots();
  dots().onclick!();
  assert(
    under(strip()).find((c) => c.className.split(" ").indexOf("sheet") >= 0),
    "the menu opened",
  );
  assert(dots() !== before, "the trigger was rebuilt");
  assertEquals(
    doc.activeElement,
    dots(),
    "and focus is on the NEW trigger, so Tab goes into the menu",
  );
  // A redraw with the menu open and focus on an item keeps it on that item.
  const forget = under(strip()).find((c) => c.className.split(" ").indexOf("sheet") >= 0)!
    .children
    .find((b) => b.textContent === "delete")! as unknown as { focus: () => void };
  forget.focus();
  drawPanel(ROWS, "api");
  const again = under(strip()).find((c) => c.className.split(" ").indexOf("sheet") >= 0)!
    .children
    .find((b) => b.textContent === "delete");
  assert(again !== (forget as unknown), "the item was rebuilt by the redraw");
  assertEquals(doc.activeElement, again, "and keeps the focus");
});

/**
 * THE WHOLE BUTTON IS THE LINK. Xiaohu, 2026-09-24: "to switch workspaces, i can only click the text of the
 * item on the side bar. If I clicked on the black space inside a workspace button on the side bar, it doesn't
 * work."
 *
 * He was right, and the markup said why: `.wsrow` owned the 7px/8px padding, the hover border and the `here`
 * background, while `<a class="ws">` sat INSIDE it — and an anchor covers only its own content box. So the
 * ring of padding lit up on hover and then swallowed the click. A control that highlights and ignores you is
 * worse than one that looks inert.
 *
 * THE PROPERTY, not the pixels: a fake DOM has no geometry, so what is pinned is which element carries the
 * padding, and that everything you aim at is inside the anchor while the action strip is not.
 *
 * The geometry was measured in a real engine rather than asserted here — Firefox headless at 1000x420, the
 * panel drawn by this same `PANEL_JS`, `elementFromPoint` 3px inside the row's border: `div.wsrow` with no
 * enclosing link BEFORE, `a.ws` with href=/session/api AFTER, while the row's own rect stayed 10,38,227,71 and a
 * screenshot of the panel came out byte-identical. The commit message carries the numbers.
 *
 * MUTANTS, both confirmed to fail this test: the padding left on `.wsrow` (the reported bug returns), and
 * `.rowacts` appended to the anchor instead of the row.
 */
Deno.test("panel: the hit area is the whole row, so the padding is the LINK's", () => {
  /** One declaration out of a rule body, or null when it is not there. */
  const prop = (body: string, name: string): string | null => {
    for (const d of body.split(";")) {
      const i = d.indexOf(":");
      if (i >= 0 && d.slice(0, i).trim() === name) return d.slice(i + 1).trim();
    }
    return null;
  };
  /** The body of one rule, by exact selector. Comments are stripped first: they contain punctuation. */
  const rule = (selector: string): string => {
    const css = PANEL_CSS.replace(/\/\*[\s\S]*?\*\//g, "");
    for (const chunk of css.split("}")) {
      const i = chunk.indexOf("{");
      if (i >= 0 && chunk.slice(0, i).trim() === selector) return chunk.slice(i + 1).trim();
    }
    throw new Error("no rule for " + selector);
  };

  // THE CAUSE. A row may not own padding: every pixel of it is outside the anchor and hits nothing. Absent or
  // zero both qualify -- what must not come back is a ring of it.
  const rowPad = prop(rule(".wsrow"), "padding");
  assert(
    rowPad === null || /^0/.test(rowPad),
    "the ROW must not own padding, or its ring highlights and then hits nothing: " + rowPad,
  );
  // THE FIX, and the geometry: the anchor owns the padding, so the ring is inside the link. THE NUMBERS are the
  // spacing scale's --sp-2 on every side, and what this assertion is FOR is that they are all on the anchor -
  // they were a hand-invented 7/8/6 until the scale landed (2026-10-05), and the split, not the three numbers,
  // is the property.
  assertEquals(prop(rule(".ws"), "padding"), "var(--sp-2) var(--sp-2) var(--sp-2)");
  assertEquals(
    prop(rule(".ws"), "display"),
    "block",
    "a block anchor is what makes padding a hit area",
  );
  assertEquals(
    prop(rule(".rowacts"), "padding"),
    "0 var(--sp-2) var(--sp-2)",
    "the strip keeps the row's old side and bottom, on the scale",
  );
  assertEquals(
    prop(rule(".rowacts"), "margin-top"),
    null,
    "...as padding, since the anchor now holds that gap",
  );
  // The look is the row's, still - and the FRAME IS A CLASS NOW (owner, 2026-12-01: 外框默认不要、由调用方加 .boxed):
  // a bare row is a line in a list, and a caller that wants a box per row asks for one.
  assertEquals(prop(rule(".wsrow"), "border"), null, "a bare row draws no frame");
  assert(prop(rule(".wsrow.boxed"), "border"), "the boxed row is ringed");
  assert(prop(rule(".wsrow.boxed:hover"), "border-color"), "hover still rings the boxed row");
  assert(prop(rule(".wsrow.here"), "background"), "the row you are in is still filled");

  // AND THE MARKUP THE RULES DESCRIBE, built by the real script.
  const { document, byId, make } = fakeDom();
  byId.set("wslist", make("div"));
  // `innerWidth` is a PARAMETER, not a global: Deno has no window, and the chrome PANEL_JS now carries
  // asks how wide the viewport is (onPhone) before it decides whether the list is a drawer or a column.
  const run = new Function(
    "document",
    "innerWidth",
    "location",
    PANEL_JS + "; return { drawPanel };",
  );
  const { drawPanel } = run(document, 1280, AT);
  drawPanel(ROWS, "api");
  const all = <T extends { children: T[] }>(e: T): T[] => [e, ...e.children.flatMap(all)];
  const row = byId.get("wslist")!.children[0];
  // THE LINK IS THE `.ws` SLOT (2026-12-01): the status column is a slot of its own and may come first.
  const link = row.children.find((c) => c.className === "ws")!;
  assertEquals(link.tag, "a");
  assertEquals(link.href, "/session/api", "the href is the workspace URL");
  // NO CLICK HANDLER on the row or the link: middle-click and cmd-click open a new tab because this is an
  // anchor and nothing intercepts it. A JS handler on the row would have taken that away silently.
  assertEquals(link.onclick, undefined, "the link navigates, it does not handle clicks");
  assertEquals(row.onclick, undefined, "and neither does the row");
  // TWO anchors now, and ONE tab stop. The strip's empty left side is the second one (`.fill`): the same
  // destination, so a keyboard user and a screen reader must still see one link per row -- hence tabIndex -1
  // and aria-hidden. This assertion USED to read "exactly one anchor"; the claim changed when the strip's own
  // line became clickable, and what matters was never the count but the number of ways to reach the row.
  const anchors = all(row).filter((n) => n.tag === "a");
  assertEquals(anchors.length, 2, "the link and the strip's fill");
  assertEquals(
    anchors.filter((n) => n.getAttribute("tabindex") !== "-1").length,
    1,
    "one Tab stop per row: the fill is reachable by mouse only",
  );
  const fill = anchors.find((n) => n.className === "fill")!;
  assert(fill, "the strip's empty side is an anchor");
  assertEquals(
    fill.href,
    link.href,
    "...to the same workspace, so a click anywhere in the row agrees",
  );
  assertEquals(
    fill.getAttribute("aria-hidden"),
    "true",
    "...and announces nothing, being a duplicate",
  );
  assertEquals(fill.onclick, undefined, "...and navigates rather than handling clicks");
  // AND IT CANNOT TAKE THE FOCUS, which is what makes `aria-hidden` TRUE rather than a claim Chrome refuses
  // (the owner's console, 2026-11-06: "Blocked aria-hidden on an element because its descendant retained
  // focus", naming this very element as <a class="fill current" … aria-hidden="true">). `tabindex="-1"` is not
  // enough: a link with an href is focusable BY CLICK, so pressing the strip -- the widest part of a row --
  // used to put the keyboard focus inside a subtree a screen reader is told to skip. Two properties, and the
  // browser rig (test/browser-test/panel_fill_focus.ts) is where they are measured: the press cannot place
  // the focus, and a focus that arrives another way is handed to the row's own link.
  let cancelled = false;
  fill.onmousedown!({ preventDefault: () => void (cancelled = true) });
  assert(cancelled, "a press on the strip does not place the focus in it");
  let handed = 0;
  // THE LINK IS FOUND FROM THE ROW (2026-12-01): the panel's presses are one wrapper inside the strip, so the fill
  // reaches its row through two parents and then asks for the .ws slot - which is what this stub has to answer.
  (fill.parentNode!.parentNode as unknown as { querySelector: unknown }).querySelector = (
    sel: string,
  ) => (sel === ".ws" ? link : null);
  link.focus = () => void (handed += 1);
  fill.onfocus!();
  assertEquals(handed, 1, "a focus on the hidden duplicate goes to the row's real link");
  // IN FLOW, NOT AN OVERLAY, and this rule is the whole reason: no z-index exists on this page, so an
  // absolutely positioned overlay would join the positioned layer and a LATER row's overlay would hit-test
  // over THIS row's open menu -- the bug photographed on 2026-09-23, wearing a different hat.
  assertEquals(
    prop(rule(".rowacts .fill"), "flex"),
    "1 1 auto",
    "it grows into what the buttons leave",
  );
  assertEquals(prop(rule(".rowacts .fill"), "position"), null, "nothing here is positioned");
  // MEASURED IN A REAL BROWSER, and a DOM test cannot see it: a flex child cannot cover its PARENT'S padding,
  // so with .rowacts keeping 8px sides and 8px bottom, elementFromPoint 6px inside the strip answered div.rowacts --
  // the reported bug, eight pixels wide. The negative margins are what cover it, so they are a CLAIM, not tidying
  // - and since 2026-10-05 the claim is DERIVED rather than hand-matched: calc(-1 * var(--sp-2)) is the strip's
  // own padding negated, so the two cannot drift. A literal -7px here is now a failure, which is what this
  // assertion is for (the strip's bottom went 7px -> 8px with the scale, and the old literal would have left a
  // one-pixel strip of div.rowacts uncovered: the original bug, one pixel wide).
  assertEquals(
    prop(rule(".rowacts .fill"), "margin"),
    "0 0 calc(-1 * var(--sp-2)) calc(-1 * var(--sp-2))",
  );

  // EVERYTHING YOU AIM AT IS INSIDE THE LINK: the dot, the name, the status word and the about line.
  const inside = link.text();
  // THE NAME, THE STATUS, THE TURNS AND WHEN IT BEGAN — and NOT a directory, which is on every row of one
  // loombot and said nothing (2026-10-01).
  for (const part of ["parked", "12 turns", "fix the parser", "began"]) {
    assertStringIncludes(inside, part);
  }
  // THE DOT IS NOT INSIDE THE LINK ANY MORE (2026-12-01): the owner gave the state a COLUMN of its own, outside the
  // link, so a caller can put a dot, a check or a word there. What the claim is about is that the row shows the
  // state and the link carries the words.
  assert(
    all(row).some((n) => n.className.split(" ")[0] === "dot"),
    "the row shows its state",
  );

  // AND THE ACTION STRIP IS NOT: a button inside an anchor navigates as well as acting, so the strip is a
  // SIBLING of the link, and the trigger still opens its menu.
  const strip = row.children.find((c) => c.className.split(" ")[0] === "rowacts");
  assert(strip, "the action strip is a sibling of the link, not a child of it");
  assert(!all(link).includes(strip), "...and nothing in the link is the strip");
  assert(all(link).every((n) => n.tag !== "button"), "no button is inside the anchor");
  // THE PRESSES ARE UNDER THE STRIP (2026-12-01): the panel hands the row one wrapper, so its trigger and its menu
  // are found by searching the strip rather than by reading its children.
  const trigger = under(strip).find((c) => c.className.split(" ").includes("dots"))!;
  assert(trigger, "the trigger is in the strip, after the fill");
  trigger.onclick!();
  const reopened = byId.get("wslist")!.children[0].children.find((c) =>
    c.className.split(" ")[0] === "rowacts"
  )!;
  assert(
    under(reopened).some((c) => c.className.split(" ").indexOf("sheet") >= 0),
    "the dots trigger still opens the menu",
  );
});
Deno.test("new session: the page starts one WITH the first request, and says why when it cannot", async () => {
  // **THERE IS NOTHING TO CHOOSE**: the boundary is the loombot workdir (`docs/tracking:
  // one-library-and-sessions-instead-of-workspaces`, 2026-10-01), so `/` does not browse a directory.
  // The page's ONE job is to turn what you
  // typed into a session — LAZILY, so no id exists here until the first send, which is why there is no
  // address to be at and why two tabs left open on this page make two sessions.
  //
  // THE SCRIPT IS FETCHED, not reached for: it lives in `shared/web_page_html.ts`, so this runs the page a
  // browser is actually served — and since 2026-10-22 that page is the SESSION document with no session in
  // it, the same bytes `/session/<id>` gets.
  const dir = await scratchDir("loombot-newsession-");
  const reg = new Registry({
    // THE LOOMBOT WORKDIR: where every session this process starts will work, and the one thing the page
    // says out loud instead of asking.
    workdir: dir,
    sessionOptions: () => ({
      maxContext: DEFAULT_MAX_CONTEXT,
      workdir: "",
      provider: "scripted:none",
      task: "",
      mode: "interactive",
    }),
  });
  const srv = serveRegistry(reg, 0, { ...AUTH, scope: dir, hostname: "127.0.0.1" });
  try {
    const port = (srv.addr as Deno.NetAddr).port;
    const cookie = await sessionCookie(dir);
    const get = async (path: string) =>
      await (await fetch(`http://127.0.0.1:${port}${path}`, { headers: { cookie } })).text();
    const html = await get("/");
    const script = await servedScript(html, get);
    // WHAT THE PAGE SAYS, before anything is typed: the boundary in one sentence, and no picker.
    // THE SESSION DOCUMENT, which is the whole point of serving it at `/` (2026-10-22): the composer's chip
    // strip and its own refusal line are here, so a pasted picture can attach before the first message.
    assertStringIncludes(html, 'id="chips"', "the picker can attach: it has the chip strip");
    assertStringIncludes(html, 'id="composermsg"', "and one line for a refusal");
    assert(!html.includes('id="dirs"'), "there is no directory browser on it");
    assert(!html.includes('id="newname"'), "and no folder maker");

    const { document, byId, make } = fakeDom();
    // THE PAGE'S OWN ELEMENTS, from the bytes just fetched: a browser hands the script exactly the ids the
    // document carries, so this rig cannot drift from the page (it listed them by hand until 2026-10-22,
    // when `/` stopped being a page with eight elements).
    for (const id of [...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1])) {
      byId.set(id, make("div"));
    }
    // EVERY REQUEST, with its method — because the panel's read is a GET of the same path this page POSTs
    // to, and "nothing was sent" has to mean nothing was CREATED.
    const calls: { url: string; method: string; body?: unknown }[] = [];
    let answer: unknown = { ok: true, id: "20261001T035309" };
    const fakeFetch = (url: string, init?: { method?: string; body?: string }) => {
      calls.push({
        url,
        method: init?.method ?? "GET",
        body: init?.body ? JSON.parse(init.body) : undefined,
      });
      return Promise.resolve({
        status: 200,
        json: () => Promise.resolve(url === "/apis/sessions" ? answer : []),
      });
    };
    const location = { href: "", search: "", pathname: "/" };
    // `innerWidth` for the chrome the panel's script carries, and `setInterval` because the page starts the
    // panel's read at load. `localStorage` is left out on purpose: the chrome guards it.
    const run = new Function(
      "document",
      "innerWidth",
      "fetch",
      "location",
      "setInterval",
      script,
    );
    run(document, 1280, fakeFetch, location, () => 0);
    // A click handler returns nothing, so a test that clicks has to let the microtasks behind `fetch` and
    // `.json()` run before it looks.
    const tick = () => new Promise((r) => setTimeout(r, 0));

    const box = byId.get("in")!;
    // ENTER IS THE PRESS. The bar has no button, so the only way through is the page's own keydown handler —
    // the composer's rule, which is what a real keyboard exercises.
    const press = () =>
      box.onkeydown!({
        key: "Enter",
        isComposing: false,
        keyCode: 13,
        preventDefault() {},
      });
    // AN EMPTY BOX ASKS THE SERVER NOTHING: there is no request to name a session with, and no session to
    // name. Nothing is started, so nothing is sent.
    box.value = "   ";
    press();
    await tick();
    assertEquals(
      calls.filter((c) => c.method === "POST").length,
      0,
      "an empty box sends nothing: " + JSON.stringify(calls),
    );

    // A REFUSAL KEEPS THE WORDS AND SAYS WHY: the box is the only copy of what was typed, so a refusal that
    // cleared it or navigated anywhere would lose it, and one that said nothing would look like a page that
    // did not work.
    answer = { ok: false, reason: "a session starts with a request — type something and send it" };
    box.value = "try again";
    press();
    await tick();
    await tick();
    assertEquals(location.href, "", "a refusal navigates nowhere");
    assertEquals(box.value, "try again", "and leaves what you typed where it is");
    assertStringIncludes(byId.get("composermsg")!.textContent, "type something", "and says why");
    // THE COMPOSER'S LINE, not a page of its own: `#startmsg` went with the deleted page, and `say()` shows
    // this one by taking the `hidden` off it.
    assertEquals(
      (byId.get("composermsg") as unknown as { hidden?: boolean }).hidden,
      false,
      "and the line is shown, not merely written",
    );
    // NOTHING IS LEFT DISABLED: the box holds no state of its own, and the Enter below proves it is live by
    // sending what is in it.

    // THE FIRST SEND IS THE CREATION, and it comes LAST here because it is the end of what this rig can do:
    // a successful start leaves the page in flight to the session it just made, exactly as a browser does.
    // One POST carrying the text and NOTHING ELSE — no path, because a session does not choose a
    // directory — and then the move to the id that came back.
    answer = { ok: true, id: "20261001T035309" };
    const before = calls.length;
    box.value = "  fix the flaky\ntest  ";
    press();
    await tick();
    await tick();
    const sent = calls.slice(before).filter((c) => c.method === "POST");
    assertEquals(sent.length, 1, "one press, one request: " + JSON.stringify(calls.slice(before)));
    assertEquals(
      sent[0].body,
      { text: "fix the flaky\ntest" },
      "the text as typed, trimmed, and no path anywhere in the body",
    );
    assertEquals(
      location.href,
      "/session/20261001T035309",
      "and the page moves to the session it just made",
    );
  } finally {
    await srv.shutdown();
    await reg.closeAll();
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
});
Deno.test("panel: with NO device to sign with, a 401 sends you to the DOOR -- and there is no timer to stop", async () => {
  // The failure any expiring credential brings eventually: the cookie stops being accepted — it expired, a
  // restart ended the session, or the device was revoked — and the page you left open keeps re-reading a server
  // that keeps refusing it.
  //
  // **THIS IS THE CASE WHERE THERE IS NOTHING TO SIGN WITH** (2026-10-06). A 401 is no longer a logout: the
  // panel renews the session with the device key this browser holds (client/device.js) and stays
  // where it is. The door is what is left when that is impossible, and this browser holds no key at all -
  // the empty device store passed below is what makes that the case under test rather than a guess about
  // Deno's own indexedDB global. The device case and the refused case are the three tests at the end of
  // this file.
  //
  // WOULD BREAK: no redirect and the page is a frozen screenshot of a session you no longer have. The
  // clearInterval half of this is HISTORY (2026-10-20, card t20261020-015916-ab90): the page used to start the
  // panel's poll, so the door had to stop it. THE PAGE NOW STARTS NO TIMER AT ALL -- the poll is deleted from
  // client/pages/home.js and a re-read on visibilitychange/focus took its place -- so what keeps the address
  // from being re-assigned every 3 seconds is that there is no 3-second tick, and the assertions below say so
  // in both halves.
  // The scope this server runs in: a temp directory, and the same one the index sits in. It decides the
  // cookie's NAME as well as the picker's root (loombot/auth.ts `cookieName`), so the client below has to mint
  // against it — which is what a browser does by reading the name out of its jar.
  const dir = await scratchDir("loombot-panel-401-");
  const reg = new Registry({
    sessionOptions: () => ({
      workdir: "",
      provider: "scripted:none",
      task: "",
      mode: "interactive",
      maxContext: DEFAULT_MAX_CONTEXT,
    }),
  });
  const srv = serveRegistry(reg, 0, { ...AUTH, scope: dir, hostname: "127.0.0.1" });
  try {
    const port = (srv.addr as Deno.NetAddr).port;
    const html = await (await fetch(`http://127.0.0.1:${port}/pairing`)).text();
    assert(
      html.includes('id="digits"'),
      "the door we are about to be sent to is the page that mints a session",
    );

    const cookie = await sessionCookie(dir);
    const get = async (path: string) =>
      await (await fetch(`http://127.0.0.1:${port}${path}`, { headers: { cookie } })).text();
    const page = await get("/");
    const script = await servedScript(page, get);

    const { document, byId, make } = fakeDom();
    // THE PAGE'S OWN ELEMENTS, taken from the document that was just served rather than listed here: what a
    // browser hands the script is exactly the ids the document carries, so a page that loses an element it
    // wires (or gains one) changes this rig by itself.
    for (
      const id of [...page.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1])
    ) {
      byId.set(id, make("div"));
    }
    let href = "";
    let cleared = 0;
    const location = {
      pathname: "/session/api",
      search: "",
      get href() {
        return href;
      },
      set href(v: string) {
        href = v;
      },
    };
    // Every fetch refuses, exactly as a server with a forgotten cookie does.
    const fetch401 = () =>
      Promise.resolve({ status: 401, json: () => Promise.reject(new Error("not JSON")) });
    const timers: number[] = [];
    const fn = new Function(
      "document",
      "innerWidth",
      "fetch",
      "location",
      "setInterval",
      "clearInterval",
      "setTimeout",
      "WebSocket",
      "addEventListener",
      "innerHeight",
      "scrollY",
      "scrollTo",
      "indexedDB",
      script,
    );
    fn(
      document,
      1280,
      fetch401,
      location,
      (_f: unknown, _ms: number) => {
        timers.push(7);
        return 7;
      },
      (_id: number) => cleared++,
      () => 0,
      class {},
      () => {},
      800,
      0,
      () => {},
      deviceStore(new Map()),
    );
    await new Promise((r) => setTimeout(r, 0));
    assertEquals(
      href,
      "/pairing?next=%2Fsession%2Fapi",
      "sent to the form, carrying where we were",
    );
    // **BOTH HALVES, because a zero on its own cannot tell "no timer" from "a timer nobody cleared"**: the
    // served page must start NO interval, and the door must therefore clear nothing (leaveForDoor's guard
    // finds a null handle). Re-add the 3 s poll to client/pages/home.js and this goes red twice.
    assertEquals(
      timers.length,
      0,
      "the page starts no interval at all, so nothing re-navigates it",
    );
    assertEquals(
      cleared,
      0,
      "and the door has nothing to clear: there is no nav loop left to prevent",
    );
  } finally {
    await srv.shutdown();
  }
});

// ---------------------------------------------------------------------------------------------------------
// THE PANEL'S SHEET: ONE string for every page, and no width-dependent layout inside it.
//
// `/` and `/session/<id>` reach the list the same way -- the control, the drawer and the scrim -- so what is
// pinned here is that the panel's own sheet is width-free and that both pages are styled by the same
// bytes.
//
// They still read the CSS the way a BROWSER does -- which rules apply AT A WIDTH -- rather than asserting
// that a file contains something. That is what catches the mutant: a media query dropped means the rules
// only one width should get apply at every width, and a test that only looked at 390px would see nothing
// wrong.
/**
 * The CSS that applies at one viewport width: the top-level rules, plus the body of every max-width media
 * block that includes that width, in source order.
 *
 * A real cascade is not needed and not attempted -- `prop` below asks about EXACT selectors, so specificity
 * never comes into it. What is needed is the media query, because that is the whole subject.
 */
function cssAt(css: string, width: number): string {
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, "");
  let out = "";
  let i = 0;
  while (i < clean.length) {
    const at = clean.indexOf("@media", i);
    if (at < 0) {
      out += clean.slice(i);
      break;
    }
    out += clean.slice(i, at);
    const open = clean.indexOf("{", at);
    const cond = clean.slice(at + "@media".length, open);
    let depth = 0;
    let j = open;
    for (; j < clean.length; j++) {
      if (clean[j] === "{") depth++;
      else if (clean[j] === "}" && --depth === 0) break;
    }
    const max = /max-width:\s*(\d+)px/.exec(cond);
    // Deliberately not tolerant: a min-width or a feature query added later must make this test fail rather
    // than be silently ignored, because an ignored query is an assertion about the wrong stylesheet.
    assert(max, "only max-width media queries are understood here: " + cond);
    // ITS EXACT COMPLEMENT too, which is how the desktop-only sidebar rail is scoped (loombot/web.ts).
    const not = /^\s*not all and \(max-width:\s*\d+px\)\s*$/.test(cond);
    assert(not || /^\s*\(max-width:\s*\d+px\)\s*$/.test(cond), "unknown media query: " + cond);
    if (not ? width > Number(max[1]) : width <= Number(max[1])) out += clean.slice(open + 1, j);
    i = j + 1;
  }
  return out;
}

/** The winning value of one property for one EXACT selector — last declaration wins, as in CSS. */
function prop(css: string, selector: string, name: string): string | null {
  let value: string | null = null;
  // **A COMMENT IS NOT A SELECTOR** (2026-12-03): the sheets are CSS FILES now, and a file can carry a rule
  // whose selector is preceded by a comment block - the regex below would read the comment as part of the
  // selector and miss the rule. Blanking the comments first is what keeps this reader about the cascade.
  const bare = css.replace(/\/\*[\s\S]*?\*\//g, " ");
  const rules = /([^{}]+)\{([^}]*)\}/g;
  let m: RegExpExecArray | null;
  while ((m = rules.exec(bare)) !== null) {
    // **A SELECTOR LIST IS SPLIT AND TRIMMED, AND A LEADING NEWLINE IS NOT PART OF A SELECTOR** (2026-12-03):
    // the sheets are CSS FILES now, so a rule may sit on its own line after a comment, and `trim()` is what
    // makes `\n\n#panel` the selector `#panel`.
    if (!m[1].split(",").map((s) => s.trim()).includes(selector)) continue;
    for (const decl of m[2].split(";")) {
      const [k, ...v] = decl.split(":");
      if (k.trim() === name) value = v.join(":").trim();
    }
  }
  return value;
}
Deno.test("panel: PANEL_JS alone is a working list — ☰ works the drawer, and the scrim, a row and Esc close it", () => {
  // THE HOME PAGE'S CONTRACT (decisions 7 and 10) AND THE PHONE'S BEHAVIOUR, in one test: `/` loads PANEL_JS
  // and its own picker and NOTHING ELSE, so everything the list needs -- the control, the drawer state, the
  // scrim, the link walk, Esc -- has to live in the panel's script. This used to be the BANNER's test: the
  // banner was the home page's only way into the list, and this is the control that replaced it on BOTH pages.
  //
  // WOULD BREAK: the chrome left behind in client/conversation.js (nothing here would fire -- this runs PANEL_JS
  // alone); a control that does not write body data-drawer (the CSS never uncovers the drawer); aria-expanded
  // or the label not following the state (drawn but not announced); the scrim, the link walk or Esc dropped,
  // which is a drawer you cannot get out of.
  //
  // AND IT REACHES FOR NOTHING ONLY THE CONVERSATION HAS: the app panel's frame, its tab strip and #where
  // are on one page only, and this string loads on three (both of the pages in this file, and /settings).
  // QUOTE-AGNOSTIC ON PURPOSE: the check is about the NAME being reached for, not about how it is spelled,
  // and the old form (a double-quoted substring) passed for a while because the source happened to use
  // single quotes at one place and double at another.
  for (const id of ["app", "appframe", "tabs", "appclose"]) {
    assert(
      !new RegExp("['\"]" + id + "['\"]").test(PANEL_JS),
      "PANEL_JS must not reach for #" + id + ", which only the conversation page has",
    );
  }
  // `where` IS NOT IN THAT LIST, and it is not an oversight: the panel DRAWS that line (`drawPanelWhere`,
  // the phone's 'session · name' row), so the panel names the element on every page and returns early where
  // the markup has none. What makes loading the panel alone safe is therefore NOT that the name is absent --
  // it is the run below, over a DOM with no #where in it at all.
  // THE BOX IS THE EXCEPTION, AND IT IS THE POINT (2026-10-06). #in and the bar it sits in are on BOTH pages
  // that have a composer, so the behaviour they need -- the growth, the draft, the IME rule -- used to be
  // written into PAGE_JS, which the picker page never loads: Xiaohu reported a box on / that did not grow
  // and a draft that was gone the moment he opened a session. It is in THIS string now, and what keeps
  // loading it alone safe is that every use is guarded -- which is not a claim about the text: the run just
  // below points it at a fake DOM with NONE of those elements in it, so an unguarded inp. or bar. would
  // throw there before a single drawer assertion could pass.
  for (const fn of ["autoGrow", "saveDraft", "edited", "imeEnter"]) {
    assertStringIncludes(
      PANEL_JS,
      "function " + fn + "(",
      fn + " is in the string BOTH pages inline",
    );
  }
  // ONE IMPLEMENTATION: the composer appears once in the page the conversation is served, so a copy left
  // behind in PAGE_JS fails here rather than drifting quietly.
  // OVER THE PAGE'S WHOLE SCRIPT, which is the bundled file now rather than the document's own text: the
  // question is whether the conversation page ends up with ONE implementation, and it is the same one the
  // picker page loads.
  assertEquals(
    SESSION_JS.split("function autoGrow(").length - 1,
    1,
    "one autoGrow in the whole page script",
  );
  const store = new Map<string, string>();
  const storage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  };
  const { document, byId, make, fire } = fakeDom();
  // #appmenu IS HERE because the app menu is one of the drawer exits now: a pick there closes it, and
  // the two assertions below are what say so.
  for (const id of ["menu", "panel", "scrim", "wslist", "panelmsg", "appmenu"]) {
    byId.set(id, make("div"));
  }
  const run = new Function(
    "document",
    "innerWidth",
    "location",
    "localStorage",
    PANEL_JS + "; return { drawPanel };",
  );
  const { drawPanel } = run(document, 390, AT, storage); // a phone: the list is a DRAWER, not a column
  const menu = byId.get("menu")!;
  const body = document.body;

  // CLOSED AT REST, which is the whole value of the drawer on a phone: the page gets the screen and the list
  // is one tap away rather than in the way. Nothing in the markup opens it.
  assertEquals(body.dataset.drawer, "closed", "a phone starts closed");
  assertEquals(menu.getAttribute("aria-expanded"), "false", "and the control says so");
  assertEquals(menu.title, "Show the session list", "and says what a press will do");

  menu.onclick!();
  assertEquals(body.dataset.drawer, "open", "the control opens it");
  assertEquals(menu.getAttribute("aria-expanded"), "true", "announced as open");
  assertEquals(menu.title, "Hide the session list", "and what a second press will do");
  assertEquals(menu.getAttribute("aria-label"), menu.title, "the same words to a screen reader");

  // THE SCRIM closes it, and a tap on it does not move the caret out of whatever you were writing.
  let cancelled = false;
  byId.get("scrim")!.onmousedown!({ preventDefault: () => void (cancelled = true) });
  assert(cancelled, "a tap on the scrim does not move focus off the composer");
  byId.get("scrim")!.onclick!();
  assertEquals(body.dataset.drawer, "closed", "the scrim closes it");

  // CHOOSING A WORKSPACE closes it: any link in the panel. The walk starts at what was clicked and stops at
  // the panel, so the row's dots button -- which is not a link -- leaves the drawer where it is.
  menu.onclick!();
  drawPanel(ROWS, null);
  // THE LINK IS THE `.ws` SLOT, not child zero (2026-12-01: the status column may come first).
  const link = byId.get("wslist")!.children[0].children.find((c) => c.className === "ws")!;
  assertEquals(link.href, "/session/api", "precondition: a row is a link to its workspace");
  (byId.get("panel")!.onclick as (e: unknown) => void)({ target: link });
  assertEquals(body.dataset.drawer, "closed", "a link in the panel closes it");

  // AND A PICK IN THE APP MENU IS THE SAME EXIT -- which it was not until 2026-10-09. #appmenu is NOT
  // inside #panel, so it was never bound: a tab clicked there switched the app UNDER a drawer that stayed
  // open, and the scrim (fixed, --bg at 70%) went on covering the app that had just arrived. Xiaohu read
  // that as "the board is grey", and a reload cleared it because a phone STARTS closed.
  //
  // WHAT A FINGER LANDS ON IS THE LABEL INSIDE THE ANCHOR, not the anchor: the tab below is clicked at the
  // span, which is what makes the walk UP do the finding. The separator is the dots button on a row again
  // -- not a choice, so it must leave the drawer where it is.
  menu.onclick!();
  const appMenu = byId.get("appmenu")!;
  const sep = make("div");
  const tab = make("a");
  tab.href = "/session/api/app/viewer";
  const tabLabel = make("span");
  tab.appendChild(tabLabel);
  appMenu.appendChild(sep);
  appMenu.appendChild(tab);
  assertEquals(
    tab.getAttribute("href"),
    "/session/api/app/viewer",
    "precondition: a tab is a link",
  );
  (appMenu.onclick as (e: unknown) => void)({ target: sep });
  assertEquals(body.dataset.drawer, "open", "the separator is not a choice: the drawer stays");
  (appMenu.onclick as (e: unknown) => void)({ target: tabLabel });
  assertEquals(body.dataset.drawer, "closed", "a tab in the app menu closes the drawer");

  // ESC, and ONLY while it is open: the composer and the agent card have an Escape of their own.
  menu.onclick!();
  assertEquals(body.dataset.drawer, "open", "open again");
  fire("keydown", { key: "a" });
  assertEquals(body.dataset.drawer, "open", "another key is not Esc");
  fire("keydown", { key: "Escape" });
  assertEquals(body.dataset.drawer, "closed", "Esc closes it");
  fire("keydown", { key: "Escape" });
  assertEquals(body.dataset.drawer, "closed", "and with it shut, Esc changes nothing");
  assertEquals(store.size, 0, "and a phone remembers NOTHING about the drawer, deliberately");

  // AND THE SAME STRING DOES THE DESKTOP, with no PAGE_JS either: body data-side, which the sheet turns into
  // "no column" and gives the width back to the page (the home page's own `main` rule is in that same sheet).
  // A STORE OF ITS OWN, not the process's: Deno HAS a working localStorage (measured: it answered 'hidden'
  // from a previous run of this very file), and a remembered state nobody chose is how this assertion would
  // pass or fail for the wrong reason. The disk-history lane injects one for the same reason.
  const desk = fakeDom();
  for (const id of ["menu", "panel", "scrim", "wslist", "panelmsg"]) {
    desk.byId.set(id, desk.make("div"));
  }
  const deskRun = new Function(
    "document",
    "innerWidth",
    "location",
    "localStorage",
    PANEL_JS + "; return { drawPanel };",
  );
  deskRun(desk.document, 1280, AT, storage);
  assertEquals(desk.document.body.dataset.side, "open", "shown by default on a desktop");
  desk.byId.get("menu")!.onclick!();
  assertEquals(desk.document.body.dataset.side, "hidden", "the control hides the column");
  // The chrome shuts the drawer at load on EVERY page -- that is the phone's starting state, and the markup
  // carries no attribute for it -- so what a desktop must never do is OPEN one: its control writes data-side
  // and leaves the drawer where the load put it.
  assert(
    desk.document.body.dataset.drawer !== "open",
    "a desktop never opens the drawer, before or after the press",
  );
  assertEquals(store.get("loom.side"), "hidden", "and the choice is remembered as loom.side");
  // A RELOAD COMES BACK TO IT: the same store, a fresh page, nothing clicked.
  const again = fakeDom();
  for (const id of ["menu", "panel", "scrim", "wslist", "panelmsg"]) {
    again.byId.set(id, again.make("div"));
  }
  new Function("document", "innerWidth", "location", "localStorage", PANEL_JS)(
    again.document,
    1280,
    AT,
    storage,
  );
  assertEquals(again.document.body.dataset.side, "hidden", "a reload keeps the column you hid");
});
// ---------------------------------------------------------------------------------------------------------
// THE LIFECYCLE VERBS, driven from the panel against a REAL server.
//
// Xiaohu: "on loombot, how do we stop a session? or reset a session?" -- and until this landed the answer was
// that you could not, from the UI. /stop, /forget and /clear have been in the server since d11f5de with
// route tests each, and NO page JS called any of them: the only control a page had was the stop button on a
// conversation, which sends an interrupt and is a different verb.
//
// So these tests are not about the routes (tests/loombot_routes_test.ts owns those). They are about the PANEL
// being able to reach them: a control per verb, found on the row by the words a person would read, activated
// the way a click activates it, and then the EFFECT checked on the server and on disk.

/** A real server, a real registry, and a workspace with a conversation in it for CLEAR to archive. */
async function withPanel(
  fn: (c: {
    reg: Registry;
    base: string;
    cookie: string;
    ws: { id: string; path: string };
    other: { id: string; path: string };
    convo: string;
  }) => Promise<void>,
): Promise<void> {
  const scope = await scratchDir("loombot-verbs-");
  const script = join(scope, "s.json");
  await Deno.writeTextFile(
    script,
    JSON.stringify(Array.from({ length: 8 }, () => ({ final: "ACK" }))),
  );
  const reg = new Registry({
    // THE LOOMBOT WORKDIR: every session this registry adopts works here (2026-10-01).
    workdir: scope,
    sessionOptions: () => ({
      maxContext: DEFAULT_MAX_CONTEXT,
      workdir: "",
      provider: "scripted:" + script,
      task: "",
      mode: "interactive",
    }),
  });
  // ONE WORKDIR, so `name` is only what this file calls the session — its folder is under `scope`, which
  // is what `ws.path` is now for every row (2026-11-08).
  const mk = (_name: string) => {
    const r = reg.create();
    if (!r.ok) throw new Error(r.reason);
    return { id: r.sess.id, path: scope };
  };
  const ws = mk("api");
  const other = mk("web");
  // A CONVERSATION ON DISK, so delete has something to archive. In the folder named after the session — the
  // id IS the folder name (`Registry.conversationFile`), which is what lets two sessions share a directory.
  const convo = join(ws.path, ".loom", "sessions", ws.id, "conversation.jsonl");
  await Deno.mkdir(join(ws.path, ".loom", "sessions", ws.id), { recursive: true });
  await appendSession(convo, [{ role: "user", from: "human", content: "remember me" }]);
  const srv = serveRegistry(reg, 0, { ...AUTH, scope });
  const base = "http://127.0.0.1:" + (srv.addr as Deno.NetAddr).port;
  try {
    await fn({ reg, base, cookie: await sessionCookie(scope), ws, other, convo });
  } finally {
    await srv.shutdown();
    await reg.closeAll();
    await Deno.remove(scope, { recursive: true }).catch(() => {});
  }
}

/**
 * THE ARCHIVE A CONVERSATION BECAME, found BESIDE it rather than read out of the notice.
 *
 * That is the change of 2026-10-06 stated as a test: the panel's notice reports what CHANGED, so a test that
 * parsed the archive's path out of the notice would be asserting the very thing Xiaohu took out ("the side
 * panel is not the log"). The file is what makes "it can be read back" true, and it is found where the server
 * puts it (`archiveSession`: deleted-<stamp>.jsonl beside the conversation, in the session's own folder).
 */
function archivedBeside(convo: string): string | undefined {
  const dir = join(convo, "..");
  const found: string[] = [];
  for (const entry of Deno.readDirSync(dir)) {
    if (entry.name.startsWith("deleted-") && entry.name.endsWith(".jsonl")) {
      found.push(join(dir, entry.name));
    }
  }
  return found.sort().pop();
}

/**
 * The panel script, wired to a REAL server: the same `fetch` a browser would make, minus the cookie jar.
 *
 * Not a fake fetch (the picker test above uses one, because there the CONTRACT is the thing). Here the point
 * is that activating a control changes the server, so anything less than a real request could pass while the
 * button pointed at the wrong verb -- which is the mutant that matters most.
 */
function panelAgainst(base: string, cookie: string, confirmAnswer = true) {
  const { document, byId, make, fire } = fakeDom();
  // `menu` is one of them now: PANEL_JS wires the list control at load, and a rig without it would run the
  // panel without the chrome the home page depends on.
  for (const id of ["panel", "menu", "wsbody", "wslist", "panelmsg"]) byId.set(id, make("div"));
  const asked: string[] = [];
  const location = { href: "" };
  const fetcher = (path: string, init?: RequestInit) =>
    fetch(base + path, { ...init, headers: { ...(init?.headers ?? {}), cookie } });
  const confirmer = (text: string) => {
    asked.push(text);
    return confirmAnswer;
  };
  const run = new Function(
    "document",
    "innerWidth",
    "fetch",
    "location",
    "confirm",
    PANEL_JS + "; return { drawPanel, refreshPanel };",
  );
  const { drawPanel, refreshPanel } = run(document, 1280, fetcher, location, confirmer);
  // THE DIALOG IS THE RENAME'S OWN, and a test finds it from the BODY: it is not in the list, and the fake
  // answers getElementById only for the ids a rig registered.
  return {
    document,
    byId,
    drawPanel,
    refreshPanel,
    asked,
    location,
    fire,
    dialog: () => dialogOf(document.body as unknown as ActEl),
  };
}

/** A node of the fake DOM, as much of one as these tests touch. `disabled` is set by the page, not the fake. */
interface ActEl {
  tag: string;
  className: string;
  textContent: string;
  title: string;
  disabled?: boolean;
  /** The rename DIALOG's field: its text, and the handlers the page wires on it. */
  value: string;
  href: string;
  /**
   * ATTRIBUTES AND A PARENT, both of which the rename dialog is read by: the ids it sets (`getAttribute` is
   * the only way back to them — the fake keeps attributes and plain properties apart, as a browser does) and
   * the body it is appended to, which is the whole reason nothing can size its field.
   */
  getAttribute: (k: string) => string | null;
  parentNode?: ActEl | null;
  /** THE CARD'S CLOSED STATE: `hidden` on the cover, which is what the script toggles. */
  hidden?: boolean;
  /**
   * FOCUS AND SELECTION, which the rename dialog asks its field for a tick after it opens, and `disabled`
   * set by the page on a control that is waiting on something.
   */
  focus?: () => void;
  select?: () => void;
  /** Where the field is scrolled to; the dialog puts it back at the head of the name (see openRenameModal). */
  scrollLeft?: number;
  /** Text as a person would read it: the node's own plus everything under it (the fake DOM has `text`). */
  text: () => string;
  oninput?: (e?: unknown) => void;
  onkeydown?: (e: {
    key?: string;
    keyCode?: number;
    isComposing?: boolean;
    preventDefault: () => void;
  }) => void;
  /**
   * A press carrying WHERE it happened, because one handler looks at that: a sheet item yields to a press
   * aimed past the sheet. `onclick!()` with no event is how every other test presses -- a keyboard press,
   * which has no point to aim with -- and it stays valid on purpose.
   */
  onclick?: (e?: { clientX?: number; clientY?: number; detail?: number }) => void;
  /**
   * THE RENAME DIALOG'S SCRIM, and the phase that matters for it: a mousedown is what moves the caret, so the
   * scrim cancels it and the field keeps the focus -- and the press itself closes nothing.
   */
  onmousedown?: (e: { target?: unknown; preventDefault: () => void }) => void;
  children: ActEl[];
}

/** Every node under one, in document order: how a test finds the rename DIALOG's field and its buttons. */
function under(root: ActEl): ActEl[] {
  return [root, ...root.children.flatMap(under)];
}

/** The ⋯ trigger, which is all a row shows until someone opens it. */
function dots(row: ActEl) {
  // THE STRIP IS `.rowacts` (2026-11-29): the row's parts are the contract's names, so a page that is not the panel
  // draws the same four classes. The helper keeps its own name - what it FINDS is the strip. `rowacts` is the key
  // the callers read, so the returned object spells the class it found.
  const acts = row.children.find((c) => c.className.split(" ")[0] === "rowacts");
  assert(acts, "the row has an action strip");
  // **THE PANEL'S OWN PRESSES SIT IN A WRAPPER INSIDE THE STRIP** (2026-12-01): the row hands its action line to
  // `row()`, which wraps it in `.rowacts`, so the panel's fill and trigger are one level in. What the claim is
  // about is that the row offers the trigger, not which node is its parent.
  const d = under(acts).find((b) => b.className.includes("dots"));
  assert(d, "the row offers a ⋯ trigger");
  return { acts, rowacts: acts, d };
}

/**
 * THE PAGE'S ONE DIALOG, as the script builds it: ONE node at the END of <body>, hidden or not.
 *
 * It is NOT found with `getElementById`, on purpose: the fake document answers only for the ids a test
 * registered, and this node is created by the script. Nor is it found under the ROW — the field being outside
 * the row is the whole change of 2026-10-02, so a test that looked there would be asserting the bug back.
 *
 * **AND IT IS ONE HELPER FOR EVERY CARD, because there is one card** (client/panel.js `dialogBuild`): a mode
 * changes the title, the body it was handed and the action's word, and nothing else — so what a test reads is
 * the same objects whatever was opened. The model picker's own readers are here too, because they are queries
 * over the BODY the picker handed in rather than facts about a second dialog.
 */
function dialogOf(body: ActEl) {
  const cover = under(body).find((n) => n.className.split(" ")[0] === "dialogcover");
  const inside = cover ? under(cover) : [];
  const card = inside.find((n) => n.className === "dialogcard");
  const byId = (id: string) => inside.find((n) => n.getAttribute("id") === id);
  return {
    cover,
    card,
    /** Shown or shut: the attribute the script toggles on the cover (PANEL_CSS names #dialog[hidden]). */
    shown: !!cover && cover.hidden !== true,
    /** THE TITLE IS THE ACTION PLUS ITS SUBJECT, and it is the card's own words. */
    title: byId("dialogtitle"),
    /** What the card holds: the node the caller handed to `dialogOpen`. */
    body: byId("dialogbody"),
    /** THE TWO CONTROLS, in their one order: cancel, then the action. */
    cancel: byId("dialogcancel"),
    go: byId("dialogaction"),
    buttons: card ? under(card).filter((n) => n.tag === "button") : [],
    /** The rename field, in the card's body. */
    box: inside.find((n) => n.className === "rename"),
    /** The picker's promise, in its own words, before anything is pressed. */
    note: inside.find((n) => n.className.split(" ")[0] === "modelnote"),
    /** One control per candidate: the machine default, then the configured models. */
    // **A CANDIDATE IS A ROW NOW** (2026-12-02), so its press is the row own `.ws` button rather than a button the
    // picker built - the spec is on the row, and the press is the one element inside it.
    // **A CANDIDATE IS A ROW NOW** (2026-12-02): the spec is on the row and on the press inside it, and the press is
    // what a person clicks - so this answers the presses, in the list own order.
    options: inside.filter((n) =>
      n.getAttribute("data-spec") !== null && n.className.split(" ").indexOf("wsrow") >= 0
    ),
    /** THE PICK: the candidate whose spec this session's next start is built with. */
    chosen: inside.filter((n) => n.className.split(" ").indexOf("chosen") >= 0),
    /** WHAT IT IS ON NOW: absent unless the machine says a session is running (`row.runningModel`). */
    running: inside.filter((n) => n.className.split(" ").indexOf("running") >= 0),
    /** THE ONE LINE that explains a difference, and empty when there is nothing to explain. */
    line: inside.find((n) => n.className.split(" ")[0] === "modelrun"),
    /** What a refused save says, with the card still up. */
    msg: inside.find((n) => n.className.split(" ")[0] === "modelmsg"),
  };
}
/**
 * The control a person would click, found by the words on it — now behind the row's ⋯ menu, which this opens
 * if it is shut.
 *
 * It takes a GETTER for the row and not the row, and that is the whole reason this helper exists: opening the
 * menu calls drawPanel, which empties #wslist and rebuilds every row, so any element the caller was holding
 * is stale the moment the trigger is pressed. A test written against the old node passes while asserting
 * about a row that is no longer on the page.
 */
function control(getRow: () => ActEl, label: string) {
  // THE SHEET IS UNDER THE STRIP, NOT A DIRECT CHILD OF IT (2026-12-01): the panel's presses are one wrapper in.
  const under = (root: ActEl): ActEl[] => [root, ...root.children.flatMap(under)];
  if (!under(dots(getRow()).rowacts).some((c) => c.className.split(" ").indexOf("sheet") >= 0)) {
    dots(getRow()).d.onclick!();
  }
  const sheet = under(dots(getRow()).rowacts).find((c) =>
    c.className.split(" ").indexOf("sheet") >= 0
  );
  assert(sheet, "the ⋯ trigger opens a menu");
  return sheet.children.find((b) => b.textContent === label);
}

/**
 * THE ROW OF ONE SESSION, FOUND BY THE IDENTITY THE PAGE PUT ON IT — never by an index into a list.
 *
 * THE DEFECT THIS REPLACES (card t20261009-220526-0065; measured: ONE full-file run in 64). The lookup
 * used to read `…filter((n) => n.className !== "wsgap")[c.reg.list().findIndex((r) => r.id === id)]`:
 * the registry is asked WHERE a session is, and that many rows are taken along the DOM. But the DOM is a
 * drawing of an EARLIER list, and `list()` is ordered running-first (`registry.ts`, `key`), so the moment
 * a stop lands the two rows trade places IN THE LIST while the panel has not redrawn: the index is then the
 * OTHER session's row — whose menu is open and whose control reads 'stopping…'. `control(…, "stop agent")`
 * answered `undefined`, and the failure was "Cannot read properties of undefined (reading 'onclick')",
 * naming neither the row nor the reason.
 *
 * THE IDENTITY IS ON THE NODE: every control in a row carries `data-focus="<session id> …"`
 * (`client/panel.js`), and the ⋯ trigger's is `"<id> dots"`. No redraw and no reordering can move that.
 *
 * It fails LOUD when no row carries the id: which id was asked for, and which ids the panel IS showing.
 */
function rowFor(list: { children: ActEl[] }, id: string): ActEl {
  const rows = list.children.filter((n) => n.className !== "wsgap");
  const shown = (row: ActEl) =>
    under(row).find((n) => (n.getAttribute("data-focus") ?? "").endsWith(" dots"))
      ?.getAttribute("data-focus")?.replace(/ dots$/, "") ?? "(a row with no trigger)";
  const found = rows.find((row) =>
    under(row).some((n) => n.getAttribute("data-focus") === id + " dots")
  );
  assert(
    found,
    "no row for session " + id + " — the panel is showing: " + rows.map(shown).join(", "),
  );
  return found;
}

/**
 * PRESS THE CONTROL A PERSON WOULD CLICK, and where it is not there say WHICH menu was open and WHAT it
 * offered. `control` answers `undefined` on purpose — a closed row has no 'stop agent', and one test
 * asserts exactly that — so an absent control where one IS PRESSED has to become a sentence here. The
 * shape it replaces, `control(…).onclick!()`, says only "Cannot read properties of undefined (reading
 * 'onclick')" — which is what this card's red said.
 */
async function press(getRow: () => ActEl, label: string, on: string): Promise<void> {
  const found = control(getRow, label);
  assert(
    found,
    "no '" + label + "' to press on " + on + " — the menu it was looked for in offers " +
      offeredInMenu(getRow),
  );
  await found.onclick!();
}

/** The words on the open menu of one row: for a failure message that says who was not ready. */
function offeredInMenu(getRow: () => ActEl): string {
  const sheet = dots(getRow()).rowacts.children.find((c) =>
    c.className.split(" ").indexOf("sheet") >= 0
  );
  return sheet
    ? sheet.children.map((b) => "'" + b.textContent + "'").join(", ")
    : "(no menu is open)";
}

/**
 * WAIT FOR THE EFFECT, NOT FOR THE CLOCK (2026-10-09).
 *
 * `onclick` CANNOT be awaited for the panel's round trip: the shipped handler calls `runPanelVerb(...)`
 * and drops its promise (`client/panel.js:504`), so a press is followed by a fixed `setTimeout(…, 80)`
 * and the verdict becomes a measurement of THIS MACHINE. MEASURED by putting that constant back to 0: this
 * test fails at `and the page whose agent it was returns to the picker` in 95ms, on an otherwise idle
 * machine — the same failure the card saw about one run in fifteen. Stopping an agent and deleting a
 * session are the slowest things this panel does.
 *
 * The bound is a HANG DETECTOR, not a deadline: a panel that never lands still fails, at the assertion
 * that names what did not happen — the assertions are unchanged, only the moment of looking is.
 */
async function until(what: () => boolean, ms = 2_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!what() && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 5));
  }
}

Deno.test("panel: every lifecycle verb has a control, and activating it does the thing", async () => {
  // ONE CONTROL PER VERB, and the EFFECT is what is asserted -- the row leaving the panel, the conversation
  // emptied with its archive on disk, the agent closed. A test that only found the buttons would pass with
  // all three wired to the same route.
  //
  // WOULD BREAK: any control missing, any control pointing at another verb (checked by mutation, below), a
  // delete that reports nothing on the page you stay on, or forget taking the conversation with it.
  await withPanel(async (c) => {
    // AN OPEN AGENT, because stopping one is only offered for an agent that is running -- and because a stop
    // that closed nothing would look identical to a stop that worked.
    await c.reg.open(c.ws.id);
    const p = panelAgainst(c.base, c.cookie);
    const rows = await (await fetch(c.base + "/apis/sessions", { headers: { cookie: c.cookie } }))
      .json();
    p.drawPanel(rows, c.ws.id);
    const rowOf = (id: string) => rowFor(p.byId.get("wslist")!, id);

    // THE CONTROLS EXIST, on the row, saying what they do. The pair reads at a glance as Interrupt (the
    // item the same menu puts above) and "stop agent", and they must not read the same: Interrupt ends the
    // TURN in flight and leaves the agent running, while this one ends the PROCESS. Both used to lead with
    // "stop", which is the ambiguity these two words buy back.
    const open = () => rowOf(c.ws.id);
    assert(control(open, "stop agent"), "a running agent can be stopped from its row");
    assert(control(open, "delete"), "and the session deleted");
    assertStringIncludes(
      control(open, "stop agent")!.title,
      "conversation is KEPT",
      "and the ambiguous one says what it is not",
    );
    // A CLOSED workspace is not offered a stop, because there is nothing to stop.
    assertEquals(
      control(() => rowOf(c.other.id), "stop agent"),
      undefined,
      "no stop on a workspace with no agent running",
    );

    // STOP: the agent is closed and the row stays -- and because this IS the session the page is watching,
    // it also goes back to the picker. Both halves have a test of their own below.
    await control(open, "stop agent")!.onclick!();
    // THE LAST OBSERVABLE OF THE WHOLE PRESS: the stop landed AND the page went back to the picker. Both
    // assertions below it then read a finished interaction instead of a lucky one.
    await until(() => p.location.href === "/");
    assertEquals(c.reg.list().find((w) => w.id === c.ws.id)!.open, false, "the agent is closed");
    assert(c.reg.list().some((w) => w.id === c.ws.id), "and the row is still there");
    assertEquals(p.location.href, "/", "and the page whose agent it was returns to the picker");

    // DELETE: THE ONLY DESTRUCTIVE CONTROL, and it absorbed the pair that used to be here. `forget` took
    // the row and left the conversation where it was, because opening the folder brought it back; `clear`
    // emptied the conversation and kept the row for somebody who wanted to keep typing. A session is
    // CREATED rather than opened, so the pair collapses into one verb: the row goes, the agent is stopped,
    // and the conversation is ARCHIVED -- the file is named in the CONFIRMATION, before the act, and the
    // notice afterwards says only that the session went (2026-10-06).
    //
    // WOULD BREAK: a delete wired to the old forget route (the row goes and the conversation stays live,
    // with nothing reported); a delete that archived nothing (the record is gone); a confirm whose answer
    // is ignored (the next test, and the worst bug this column can have).
    await appendSession(c.convo, [{ role: "user", from: "human", content: "still here" }]);
    // THE STOP ABOVE went to the picker, which is its job. This asserts a delete does NOT navigate from a
    // page that is showing ANOTHER session, so the record is cleared first.
    p.location.href = "";
    // THE ROW'S NAME IS READ WHILE THE ROW IS STILL THERE: the confirmation and the notice both name the
    // session, and both are asserted as EQUALITIES below, so neither can drift from the other.
    const title = c.reg.list().find((w) => w.id === c.ws.id)!.title;
    p.drawPanel(c.reg.list(), c.other.id);
    await control(() => rowOf(c.ws.id), "delete")!.onclick!();
    // The confirmation is SYNCHRONOUS (it is the `confirm` the handler calls), and everything after it
    // waits on the line the panel writes when the delete lands — the last thing of the press.
    assertEquals(p.asked.length, 1, "delete asked before doing it");
    await until(() => p.byId.get("panelmsg")?.textContent === "deleted " + title);
    // THE WARNING KEEPS AN ASSERTION OF ITS OWN, AND IT IS WHOLE (Xiaohu, 2026-10-06): the notice below no
    // SHORT ON PURPOSE (Xiaohu, 2026-10-24): a confirmation is a pause, not a briefing. The path, the
    // archive's file name, `<timestamp>` and the run-folder sentence were all true and all noise. What is
    // pinned is that it NAMES the row and says the one thing a person needs before the act - that the
    // conversation is kept - and that an edit which lengthens it again has to argue for every word.
    assertEquals(
      p.asked[0],
      "Delete " + title + "?\n\nIts conversation is archived — nothing said is lost.",
      "the confirmation names the row and says the conversation is kept: " +
        JSON.stringify(p.asked[0]),
    );
    assert(!c.reg.list().some((w) => w.id === c.ws.id), "the row is gone from the panel");
    // ARCHIVED BY MOVING IT: nothing is left at the path a session resumes from, and the history is beside it,
    // named for when it was deleted. Asserted as the property and not as the mechanism -- and, since
    // 2026-10-06, found ON DISK rather than read out of the notice: the notice states the change now, and the
    // archive is what makes "it can be read back" true.
    assert(!existsSync(c.convo), "nothing is left to resume from");
    // ONE LINE, AND IT IS WHAT CHANGED (Xiaohu, 2026-10-06: "the side panel is not the log"). AN EQUALITY, not
    // a substring: a substring would let the archive path -- and then the run folders -- grow back into the
    // notice one clause at a time, which is the defect this is here to prevent.
    assertEquals(
      p.byId.get("panelmsg")!.textContent,
      "deleted " + title,
      "the panel says what changed, and nothing else",
    );
    const archive = archivedBeside(c.convo);
    assert(archive, "and the archive is a file that is really there, beside the conversation");
    assertStringIncludes(await Deno.readTextFile(archive!), "still here", "with the history in it");
    assertEquals(
      p.location.href,
      "",
      "and we did not navigate: it was not the session we are in",
    );
  });
});

Deno.test("panel: declining the DELETE does nothing at all, and deleting the session you are in goes home", async () => {
  // TWO EDGES that decide whether these controls are safe to have in a narrow column next to the row you
  // click to switch session.
  //
  // WOULD BREAK: a confirm whose answer is ignored (the worst possible bug here -- a misclick would archive a
  // conversation out from under the person), and a delete that leaves you on the page of a session the panel
  // no longer has, whose socket cannot open.
  await withPanel(async (c) => {
    // SAID NO: no archive is made, the conversation is untouched, and nothing is reported.
    const no = panelAgainst(c.base, c.cookie, false);
    no.drawPanel(c.reg.list(), c.ws.id);
    // A GETTER, not the node: opening the menu redraws the panel, so a captured row is stale immediately.
    // AND THE ROW OF THE SESSION THE PAGE IS SHOWING, not `children[0]`: the list is running-first and then
    // by last activity, so which row is first is a fact about the two fixtures rather than about this test.
    // THE ROW BY ITS IDENTITY, through the same helper the stop test uses at the top of the file: an index
    // into `c.reg.list()` answers about the LIST and not about the drawing (`rowFor` says why).
    const here = (p: { byId: Map<string, { children: ActEl[] }> }) =>
      rowFor(p.byId.get("wslist")!, c.ws.id);
    await control(() => here(no), "delete")!.onclick!();
    await new Promise((r) => setTimeout(r, 80));
    assertEquals(no.asked.length, 1, "it asked");
    assertStringIncludes(
      await Deno.readTextFile(c.convo),
      "remember me",
      "and took NO for an answer",
    );
    assertEquals(
      no.byId.get("panelmsg")!.textContent,
      "",
      "and said nothing, because nothing happened",
    );

    // DELETING THE ONE YOU ARE IN: the row goes and so do you, because this page now points at a session
    // the panel does not have and its socket would fail to open.
    const doomed = c.reg.list().find((w) => w.id === c.ws.id)!;
    const yes = panelAgainst(c.base, c.cookie);
    yes.drawPanel(c.reg.list(), c.ws.id);
    await control(() => here(yes), "delete")!.onclick!();
    // THE EFFECT, NOT THE CLOCK: the notice rides in the address of the page this press sends you to.
    await until(() => yes.location.href.includes("/?panelmsg="));
    assert(!c.reg.list().some((w) => w.id === c.ws.id), "the row is gone");
    // AND THE NOTICE RIDES IN THE ADDRESS OF THE PAGE WE LAND ON, which is the assertion that CHANGED SIDES
    // (2026-10-01). It used to be `assertEquals(yes.location.href, "/", "we are sent home")` -- green while
    // the header said the message went nowhere: the line was written into #panelmsg on the page being thrown
    // away, so deleting the session you were looking at said NOTHING AT ALL. What the address carries now is
    // the change itself, one short line (2026-10-06), and the next test is the page that reads it.
    assertStringIncludes(
      yes.location.href,
      "/?panelmsg=",
      "we are sent home WITH the notice: " + yes.location.href,
    );
    const notice = decodeURIComponent(yes.location.href.slice("/?panelmsg=".length));
    // THE WHOLE NOTICE, AS AN EQUALITY: one line, what changed, and nothing else rides in the address
    // (Xiaohu, 2026-10-06). WOULD BREAK: the archive path growing back into it -- which is what used to ride
    // here, and what made the line a log entry rather than a statement of the change.
    assertEquals(
      notice,
      "deleted " + doomed.title,
      "the notice is the change, and only the change",
    );
    // AND THE ARCHIVE IS STILL REAL, found beside the conversation rather than parsed out of the notice.
    const moved = archivedBeside(c.convo);
    assert(moved, "and the archive is a file that is really there, beside the conversation");
    assertStringIncludes(await Deno.readTextFile(moved!), "remember me", "with the history in it");
  });
});

Deno.test("panel: the landing page DRAWS the notice it arrived with, and takes it out of the address", () => {
  // THE OTHER HALF, and the half that makes the one above worth anything: an address carrying a notice shows
  // nothing unless the page that was ASKED FOR draws it. Driven the way a browser drives it -- PANEL_JS
  // evaluated with an address and a history -- and not by reading the source, because what is being asserted
  // is what a person sees when the load finishes.
  //
  // WOULD BREAK: a notice that is parsed but never drawn; a page that re-reports the same delete on every
  // reload, because the address was left as it was; a page that clears the address and the line with it; and
  // a page that has to ASK the server before it can say what happened -- the notice is in the address, so no
  // round trip is owed, and this asserts that nothing was fetched on the way.
  const { document, byId, make } = fakeDom();
  for (const id of ["panel", "menu", "wsbody", "wslist", "panelmsg"]) byId.set(id, make("div"));
  // WHAT RIDES IN THE ADDRESS IS THE CHANGE, one line and nothing else (Xiaohu, 2026-10-06). What this
  // asserts is the DRAWING, and the literal is the delete notice's own shape so the test cannot outlive it.
  const text = "deleted api";
  const search = "?panelmsg=" + encodeURIComponent(text);
  const location = { href: "/" + search, search, pathname: "/" };
  const cleaned: string[] = [];
  const history = {
    replaceState: (_state: unknown, _title: string, url: string) => void cleaned.push(url),
  };
  const fetched: string[] = [];
  const run = new Function(
    "document",
    "innerWidth",
    "fetch",
    "location",
    "confirm",
    "history",
    PANEL_JS + "; return {};",
  );
  run(
    document,
    1280,
    (path: string) => {
      fetched.push(path);
      return new Promise(() => {});
    },
    location,
    () => true,
    history,
  );
  assertEquals(
    byId.get("panelmsg")!.textContent,
    text,
    "the line the previous page could not show is on the page that was asked for",
  );
  assertEquals(
    cleaned,
    ["/"],
    "and the address no longer carries it, so a reload cannot re-report it",
  );
  assertEquals(fetched, [], "without asking the server anything: the address already said it");
});

Deno.test("panel: the lifecycle verbs live behind one trigger, which toggles and survives the redraw", async () => {
  // TWO OPEN CONTROLS PER ROW -- one of them destructive -- in the narrowest column on the page is a
  // misclick waiting to happen, and it cost every row a line of height. One trigger opens them instead.
  // THE THREE are `rename`, `clear` and `delete`, and `rename` comes first because it is the only one that
  // changes the NAME rather than the life of the session. `delete` is the one verb that ends a session;
  // there is no fourth.
  //
  // WOULD BREAK: verbs left sitting open on the row, a trigger that opens but cannot shut, and the subtle
  // one -- an open menu held as DOM state, which a redraw would wipe while you read it,
  // because drawPanel empties the list and rebuilds every row.
  await withPanel(async (c) => {
    await c.reg.open(c.ws.id);
    const p = panelAgainst(c.base, c.cookie);
    p.drawPanel(c.reg.list(), c.ws.id);
    const rowOf = (id: string) => rowFor(p.byId.get("wslist")!, id);
    const acts = () =>
      rowOf(c.ws.id).children.find((ch) => ch.className.split(" ")[0] === "rowacts")!;
    // THE PANEL PRESSES ARE ONE WRAPPER INSIDE THE STRIP (2026-12-01), so both are found under it.
    const trigger = () => under(acts()).find((ch) => ch.className.includes("dots"))!;
    const sheet = () => under(acts()).find((ch) => ch.className.split(" ").indexOf("sheet") >= 0);

    // SHUT, and nothing but the trigger on the row.
    assertEquals(acts().className, "rowacts", "shut, the strip carries no menu class");
    // ONE CONTROL, not three — counted as CONTROLS rather than children, because the strip also holds the
    // `.fill` anchor now (its empty left side is part of the row's link, and an anchor is not a control).
    // THE PANEL'S PRESSES ARE ONE WRAPPER INSIDE THE STRIP (2026-12-01): the strip is the row's action SLOT and
    // `.panelacts` is what the panel put in it, so the controls are counted under the strip, not as its children.
    assertEquals(
      under(acts()).map((ch) => ch.className).filter((c) => c === "act dots"),
      ["act dots"],
      "one control, not three",
    );
    assertEquals(trigger().getAttribute("aria-expanded"), "false", "and it says so, for a reader");

    // OPEN: the four verbs, stacked, in the order they are offered, and the state announced.
    //
    // 'model' ARRIVED 2026-10-11 and it sits between the two it belongs between: 'stop agent' ends what is
    // RUNNING now, the model item decides what the NEXT start is built with, 'rename' changes the LABEL,
    // and 'delete' (last, the only one that asks first) ends the session.
    trigger().onclick!();
    assertEquals(
      sheet()!.children.map((b) => b.textContent),
      ["stop agent", "model", "rename", "delete"],
      "all four verbs are reachable, in the order of what each one changes",
    );
    assertEquals(trigger().getAttribute("aria-expanded"), "true", "announced as open");

    // THE REDRAW, which is the one that would have bitten: from scratch, menu still open.
    p.drawPanel(c.reg.list(), c.ws.id);
    assert(sheet(), "an open menu survives the redraw that happens every three seconds");

    // AND IT SHUTS, from the same trigger.
    trigger().onclick!();
    assertEquals(sheet(), undefined, "the trigger toggles");
  });
});

Deno.test("panel: stopping grays its own control, and goes back to the picker only when it was YOUR agent", async () => {
  // THE THIRD of these is a judgement worth stating: a conversation page whose agent is gone is a dead end --
  // its socket is shut and the input box sends into nothing -- so stopping the agent THIS page is watching
  // returns to the picker, while stopping another row's agent must leave you exactly where you are.
  //
  // WOULD BREAK: a control still clickable while the agent is being torn down (a second stop, on nothing),
  // a "stopping" state held in the DOM (wiped by the next redraw, so the control would look ready again
  // mid-stop), and a navigation on the wrong workspace -- which would throw you out of a conversation you
  // were reading because you stopped a DIFFERENT agent.
  await withPanel(async (c) => {
    await c.reg.open(c.ws.id);
    await c.reg.open(c.other.id);
    const p = panelAgainst(c.base, c.cookie);
    // The page is watching c.ws, so c.other is "someone else's agent".
    p.drawPanel(c.reg.list(), c.ws.id);
    const rowOf = (id: string) => rowFor(p.byId.get("wslist")!, id);

    // SOMEONE ELSE'S AGENT: grayed while it happens, reported when done, and we do not move.
    const pending = press(
      () => rowOf(c.other.id),
      "stop agent",
      "the row of the agent this page is NOT watching",
    );
    const mid = control(() => rowOf(c.other.id), "stopping…");
    assert(mid, "the control says what is happening, in the menu it was pressed in");
    assertEquals(mid.disabled, true, "and cannot be pressed again while it happens");
    await pending;
    // WAIT FOR THE EFFECT, NOT FOR THE CLOCK — the same rule as `until` above, and the second half of this
    // card's red. `onclick` CANNOT be awaited: `client/panel.js:504` calls `runPanelVerb(verb, w)` and DROPS
    // its promise, so the press returns at the handler's first `await` and the fixed 80ms that used to be
    // here measured THIS MACHINE. MEASURED 2026-10-09, whole-file runs eight at a time: press-to-message
    // 26/35/104ms (min/median/max of 48) — 80ms reds about three runs in sixty-four, at the assertion below.
    // The message is the LAST thing the page says about this stop, so it is the effect to wait for, and
    // `until`'s bound is a hang detector rather than a deadline.
    await until(() => (p.byId.get("panelmsg")?.textContent ?? "").includes("conversation is kept"));
    assertEquals(
      c.reg.list().find((w) => w.id === c.other.id)!.open,
      false,
      "that agent is closed",
    );
    assertStringIncludes(
      p.byId.get("panelmsg")!.textContent,
      "conversation is kept",
      "the page reports the stop of the agent it was NOT showing",
    );
    assertEquals(p.location.href, "", "and we stay put: it was not the workspace we are in");

    // OUR OWN AGENT: back to the picker, because this page has nothing left to show.
    await press(() => rowOf(c.ws.id), "stop agent", "the row of the session this page IS watching");
    // THE LAST OBSERVABLE OF THE PRESS (the shape the lifecycle-verbs test above uses): the stop landed AND
    // this page went to the picker, so both assertions below read a finished interaction.
    await until(() => p.location.href === "/");
    assertEquals(c.reg.list().find((w) => w.id === c.ws.id)!.open, false, "our agent is closed");
    assertEquals(p.location.href, "/", "and the page goes back to the workspace picker");
  });
});

// ---------------------------------------------------------------------------------------------------
// THE FIRST PAINT. A panel row is a real anchor, so clicking one is a full document load, and until
// 2026-09-25 the new page's `#wslist` was empty in the served markup: the panel appeared only when
// `refreshPanel`'s `await fetch('/apis/sessions')` came back. That is the flash — and, on a slow answer, the
// empty sidebar with nothing but the "open workspace" button — that Xiaohu reported while switching
// workspaces. The server now writes the rows into the page (`panelBootLine`, loombot/page_boot.ts).
//
// Asserted as a PROPERTY and not as a paint: the document CONTAINS the workspaces, and the page's own
// script draws them with every fetch left pending forever. Nothing here stops the read or changes it.

/**
 * A real server over one loombot workdir, and the pages it serves.
 *
 * **THE SUBJECT IS SOMETHING A PERSON TYPED**: what a row carries that anybody can put anything into is its
 * NAME (from the first request), not a directory path. A name is the better subject for the escaping test
 * anyway: `a</script>` is reachable by typing it.
 */
async function servedPages(
  names: string[],
  fn: (c: {
    rows: { id: string; name: string }[];
    get: (path: string) => Promise<string>;
  }) => Promise<void>,
): Promise<void> {
  const scope = await scratchDir("loombot-firstpaint-");
  const reg = new Registry({
    // ONE WORKDIR: every session this registry makes works here, which is why the rows below differ in
    // their NAMES and in nothing else.
    workdir: scope,
    sessionOptions: () => ({
      maxContext: DEFAULT_MAX_CONTEXT,
      workdir: "",
      provider: "scripted:none",
      task: "",
    }),
  });
  const rows = names.map((name) => {
    const r = reg.create();
    if (!r.ok) throw new Error(r.reason);
    // A conversation whose first request is the name, which is what `sessionName` derives a row's name from.
    appendSession(reg.conversationFile(r.sess), [{ role: "user", from: "human", content: name }]);
    return { id: r.sess.id, name };
  });
  const srv = serveRegistry(reg, 0, { ...AUTH, scope });
  const base = "http://127.0.0.1:" + (srv.addr as Deno.NetAddr).port;
  const cookie = await sessionCookie(scope);
  try {
    await fn({
      rows,
      get: async (path) => await (await fetch(base + path, { headers: { cookie } })).text(),
    });
  } finally {
    await srv.shutdown();
    await reg.closeAll();
    await Deno.remove(scope, { recursive: true }).catch(() => {});
  }
}
/**
 * A served page's own script, run with EVERY FETCH PENDING FOREVER.
 *
 * That is the whole point: whatever is on screen when this returns was drawn without a single answer from
 * the server, which is the state a browser is in for the length of one round trip after a navigation.
 */
function paintWithNoAnswers(script: string, html: string) {
  const { document, byId, make } = fakeDom();
  // THE ELEMENTS THE DOCUMENT HAS, read out of the document: since `/` is the session document (2026-10-22)
  // the page wires two dozen elements at load, and a hand-written list here would be a second copy of the
  // markup that goes stale silently. A browser hands the script exactly what the document carries.
  for (const id of [...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1])) {
    byId.set(id, make("div"));
  }
  const asked: string[] = [];
  const pending = (url: string) => {
    asked.push(url);
    return new Promise<never>(() => {});
  };
  const run = new Function(
    "document",
    "innerWidth",
    "fetch",
    "location",
    "setInterval",
    script + "; return { drawPanel };",
  );
  run(document, 1280, pending, { href: "", pathname: "/", search: "" }, () => 0);
  return { byId, asked, list: () => byId.get("wslist")! };
}

/** The one line the server writes the rows into, as it reaches the browser. */
function bootLine(html: string): string | undefined {
  return html.split("\n").find((l) => l.startsWith("var PANEL_BOOT = "));
}

Deno.test("panel: a served page carries its workspaces and paints them before any fetch answers", async () => {
  await servedPages(["alpha-repo", "beta-repo"], async ({ rows, get }) => {
    const home = await get("/");
    const page = await get("/session/" + encodeURIComponent(rows[0].id));
    // BOTH PAGES, because both draw this panel and both had the same empty first paint. The workspace page
    // is the one the bug was reported on: switching workspaces is a navigation to it.
    for (const [name, html] of [["/", home], ["/session/<id>", page]] as const) {
      for (const r of rows) {
        assertStringIncludes(html, r.id, name + " does not name the session " + r.id);
        assertStringIncludes(html, r.name, name + " does not carry the name " + r.name);
      }
    }
    // AND THE PAGE DRAWS THEM WITH NOTHING ANSWERED. `asked` proves the read still went out: this replaces
    // who does the FIRST paint, not who keeps the panel current.
    const painted = paintWithNoAnswers(await servedScript(home, get), home);
    assertEquals(
      painted.list().children.length,
      2,
      "the rows are on screen with every fetch pending",
    );
    assertStringIncludes(painted.list().text(), "alpha-repo");
    assertStringIncludes(painted.list().text(), "beta-repo");
    assert(painted.asked.length > 0, "the read no longer owns the first paint, but it still runs");
    // MUTANT: drop the rows from `servedPage` in loombot/page_assets.ts and this is the empty state again —
    // one child reading "no workspaces yet", which is exactly what the sidebar flashed.
    assert(
      !painted.list().text().includes("no sessions yet — start one"),
      "the empty state was drawn over a registry with two workspaces in it",
    );
  });
});

Deno.test("panel: a session's NAME cannot close the script tag or break the parse", async () => {
  // **A NAME, NOT A PATH** (2026-10-01): the string on a row that a person controls is what they first
  // typed, and `a</script>` needs nothing exotic to type. U+2028 and U+2029 are the other two characters
  // that end a script from inside a JSON string. They cannot reach a name through the normalizer —
  // `deriveName` collapses every run of whitespace, and both of those are whitespace to a JS regex — but
  // they CAN be in a stored name (`renameSession` clamps too, so what is left is a hand-edited or
  // future-written `session.json`), which is why the escaping is not decoration.
  const tagged = "a</script>";
  const separated = "x\u2028y";
  await servedPages([tagged, separated], async ({ rows, get }) => {
    const home = await get("/");
    const page = await get("/session/" + encodeURIComponent(rows[0].id));
    for (const [name, html] of [["/", home], ["/session/<id>", page]] as const) {
      const boot = bootLine(html);
      assert(boot, name + " carries no first paint at all");
      assert(!boot.includes("</script"), name + ": a label closed the script tag: " + boot);
      assert(
        !html.includes("\u2028") && !html.includes("\u2029"),
        name + ": a raw line separator reached the page, where it ends the script",
      );
      // AND THE VALUE SURVIVED THE ESCAPING: the served line, parsed the way a browser parses it, gives the
      // names back character for character — `a</script>` as itself, and the separator as the SPACE the
      // normalizer makes of it. An escape that merely made the page parse would fail here.
      const got = new Function(boot + "; return PANEL_BOOT;")() as { title: string }[];
      assertEquals(
        got.map((r) => r.title).sort(),
        [tagged, "x y"].sort(),
        name + ": the names did not survive being written into the page",
      );
    }
    // MUTANT: replace the escaping in `scriptSafeJson` (loombot/page_boot.ts) with a plain JSON.stringify and this test fails on the
    // served page rather than in a browser — the `</script>` in the label ends the page's only script tag.
    const painted = paintWithNoAnswers(await servedScript(home, get), home);
    assertEquals(painted.list().children.length, 2, "both rows drawn from the embedded list");
    assertStringIncludes(
      painted.list().text(),
      tagged,
      "the name reaches the DOM as TEXT, verbatim",
    );
  });
});

/**
 * ONE CONTROL, TWO LAYOUTS (unified-panels, Xiaohu 2026-09-27; the rail went, and the phone banner followed it
 * on 2026-09-30). These are the rules BOTH pages are now styled by -- `/` interpolates this same sheet -- so
 * this is also where the home page's phone behaviour is pinned. At 1200px body data-side="hidden" takes the
 * column away and gives the page its width -- the list PUSHES. At 390px none of that applies: the list is a
 * fixed DRAWER under the top row, hidden until body data-drawer="open", which also shows the scrim, and the
 * drawer keeps its own heading because no banner stands in for it any more. A desktop has no drawer and no
 * scrim.
 *
 * MUTANTS, each confirmed to fail here: the data-side rules out of their media block (a phone loses its
 * list for good); the drawer rules outside theirs (a desktop column disappears); #scrim shown at every width.
 */
Deno.test("the parser's route is GONE, and the page carries its parser instead", async () => {
  // The route existed for exactly ONE caller: the page's own module import. The parser is an import the
  // BUILD inlines into the page's one script now (`client/markdown.js` imports it, and
  // `tools/page_build.ts` bundles it), so a request for /markdown/parse.js is a request the page no longer makes -- and a 200 here would be a parser nobody asked for. The record is
  // tracking:page-dies-silently-when-a-request-fails.
  const dir = await scratchDir("loombot-mdroute-");
  const reg = new Registry({
    sessionOptions: () => ({
      maxContext: DEFAULT_MAX_CONTEXT,
      workdir: "",
      provider: "scripted:none",
      task: "",
    }),
  });
  const srv = serveRegistry(reg, 0, { ...AUTH, scope: dir, hostname: "127.0.0.1" });
  try {
    const base = "http://127.0.0.1:" + (srv.addr as Deno.NetAddr).port;
    const res = await fetch(base + "/markdown/parse.js", {
      headers: { cookie: await sessionCookie(dir) },
    });
    await res.body?.cancel();
    assertEquals(res.status, 404, "the route went with the module it served");
    // THE PAGE IS THE OTHER HALF OF IT: the parser's own functions are in the page's script, and no import
    // statement is left anywhere in it. web_test.ts owns the byte-level version of this.
    // THE PAGE IS THE OTHER HALF OF IT, and the page's parser is now IN its one bundled file: the
    // assertions are over the session page's bytes (`tests/page_script.ts`), and `tests/web_test.ts` owns
    // the same property stated over the SERVED script element.
    // `parse` and the `parseInline` it calls: `plainText` is exported by the parser for the CLI's renderer
    // and the file viewer, is called by NO page, and the bundler drops what nothing reaches.
    assertStringIncludes(SESSION_JS, "function parseInline(");
    assertStringIncludes(SESSION_JS, "function parse(");
    assert(
      !SESSION_JS.includes('from "/markdown/parse.js"'),
      "nothing imports the parser any more",
    );
  } finally {
    await srv.shutdown();
    await Deno.remove(dir, { recursive: true });
  }
});
Deno.test("panel: the list is a pushed column on a desktop and a drawer with a scrim on a phone", () => {
  // From the top row down, shared panel rules included: the page's own rules come after them and must win.
  const css = PAGE.slice(PAGE.indexOf("body { --tabsh:42px }"), PAGE.indexOf("</style>"));
  const desk = cssAt(css, 1200);
  const phone = cssAt(css, 390);
  const hidden = 'body[data-side="hidden"] ';
  const open = 'body[data-drawer="open"] ';
  assertEquals(prop(desk, hidden + "#panel", "display"), "none", "hidden is gone, not a rail");
  assertEquals(
    prop(desk, hidden + "#log", "padding-left"),
    "var(--sp-4)",
    "the transcript takes the width",
  );
  assertEquals(
    prop(desk, hidden + "#bar", "margin-left"),
    "0",
    "and so does the composer — a margin, because the shell's third row spans the window and a static box has no left",
  );
  assertEquals(prop(desk, "#panel", "display"), null, "shown by default");
  assertEquals(prop(desk, open + "#panel", "display"), null, "a desktop has no drawer");
  assertEquals(prop(desk, "#scrim", "display"), "none", "and no scrim");
  assertEquals(prop(desk, open + "#scrim", "display"), null);
  assertEquals(
    prop(desk, "#where", "display"),
    "none",
    "and no name in the top row: the list says it",
  );

  assertEquals(
    prop(phone, hidden + "#panel", "display"),
    null,
    "a desktop's hidden list cannot reach a phone",
  );
  assertEquals(prop(phone, "#panel", "display"), "none", "the drawer starts shut");
  assertEquals(prop(phone, open + "#panel", "display"), "block", "and opens on the attribute");
  assertEquals(prop(phone, "#panel", "position"), "fixed", "over the content, not in its flow");
  assertEquals(
    prop(phone, "#panel", "top"),
    "var(--tabsh, 0px)",
    "under the top row, which it never covers",
  );
  assertEquals(
    prop(phone, "#panel h2", "display"),
    "block",
    "with its heading: no banner stands in for it any more",
  );
  assertEquals(prop(phone, open + "#scrim", "display"), "block", "the scrim comes with it");
  assertEquals(
    prop(phone, "#scrim", "top"),
    "var(--tabsh, 0px)",
    "and also leaves the top row uncovered",
  );
  assertEquals(
    prop(phone, "#where", "display"),
    "flex",
    "the current session's status is in the top row",
  );
  assertEquals(
    prop(phone, "#where", "flex"),
    "0 auto",
    "with nothing left to shrink: the name, the only box here that could, is not on screen",
  );
  // THE NAME LEFT THE ROW AND THE DOT STAYED (Xiaohu, 2026-10-02). The dot is the one signal a CLOSED
  // drawer cannot give -- running, stalled, failed -- and the name is one press away in the list. HIDDEN
  // and not removed: drawPanelWhere still writes it, and its tooltip moves onto the line that is on screen.
  assertEquals(
    prop(phone, "#wherename", "display"),
    "none",
    "the session's name is not in a phone's row",
  );
  assert(
    prop(phone, "#wheredot", "display") !== "none",
    "and the dot it carried is still drawn",
  );
  // AND THE ROW CANNOT BE CROWDED OFF THE SCREEN (reported from a phone, 2026-09-30: the where-line collapsed
  // to a stub while a 34-character filename sat in a tab beside it, and the app's close control could be
  // pushed off the row entirely). With the strip gone and the name out of this line, what keeps that
  // impossible is asserted where it is decided:
  //   * a control is not negotiable -- 30px, flex:none;
  //   * the where-line is the DOT alone, floored at the 12px the dot already occupies -- it cannot be
  //     squeezed below its own content, and there is no text left in it to truncate.
  // The app button is capped instead of shrunk (max-width:46vw, below), which is the same protection the
  // strip's min-width:0 used to give: a long title costs a truncation, not the row its width.
  assertEquals(
    prop(phone, ".topbtn", "flex"),
    "none",
    "a top-row control's width is not negotiable",
  );
  // THE STRIP IS GONE, and with it the arithmetic above: the apps are one button whose menu holds them
  // (Xiaohu, 2026-09-30), so there is no flexible box in the row to shrink and nothing to scroll sideways.
  // What replaced the shrink rules is a CAP on the button's own label — a long app title is truncated rather
  // than allowed to widen the row, which is the same failure the strip's min-width:0 was protecting against.
  assertEquals(
    prop(phone, "#appmenubtn", "max-width"),
    "46vw",
    "the app button cannot take more than its share of a phone row, whatever the app is called",
  );
  assertEquals(
    prop(phone, "#appmenulabel", "text-overflow"),
    "ellipsis",
    "and a long title is cut rather than pushing the caret off the row",
  );
  assertEquals(
    prop(phone, "#where", "min-width"),
    "12px",
    "and the line's floor is the DOT's own width: 7px plus the 5px of margin .dot carries",
  );
  // NO Z-INDEX, SO ORDER DECIDES: the scrim and the drawer come after the app panel in the body.
  const body = PAGE.slice(PAGE.indexOf("<body>"));
  assert(
    body.indexOf('<div id="app"') < body.indexOf('<div id="scrim">') &&
      body.indexOf('<div id="scrim">') < body.indexOf('<div id="panel">'),
    "the drawer paints over a full-screen app, and the scrim between them",
  );
  // AND NEITHER PAGE HAS THE OLD CONTROLS: the rail and its mark went on 2026-09-27, the banner on
  // 2026-09-30, and the banner was the last of the three to exist on `/` only. A page that grew one back
  // would be a second way into the same list, which is the whole complaint this unification answers.
  for (const html of [["/", PAGE], ["/session/<id>", PAGE]] as const) {
    for (const id of ["sidetoggle", "sidemark", "panelbar"]) {
      assert(!html[1].includes('id="' + id + '"'), html[0] + " has no " + id + " any more");
    }
    assert(!/data-open/.test(html[1]), html[0] + " carries no panel-open attribute either");
  }
});

Deno.test("panel: renaming a session opens a DIALOG over the page — Save writes it, Cancel and Escape leave without writing, and a press on the backdrop does nothing at all", async () => {
  // THE FOURTH VERB (loom-hq/docs/session-naming.md rev 3), and the only one that changes a session's NAME rather
  // than its life. It is a DIALOG and not a native prompt() — an ASSUMPTION, recorded in the commit message:
  // the panel is used on a phone, where prompt() hides the very row you are renaming, fights the keyboard,
  // and is suppressed by some browsers outright.
  //
  // AND IT WAS A BOX IN THE ROW UNTIL 2026-10-02, which is what this test now holds the other way round: the
  // box was IN the DOM, focused, holding the right value, and UNREADABLE in Chrome and Safari, which painted
  // the row as a bare "…" — the field had inherited text-overflow:ellipsis from the .ws .name span it was
  // nested in. So BOTH HALVES ARE ASSERTED HERE: the row keeps drawing its name, and the field is a child of
  // <body>, where nothing above it can set its width, its font or its overflow.
  //
  // WOULD BREAK: a rename keyed by NAME (the next test has that invariant), a field that loses what you typed
  // when a redraw comes, a scrim press or an Escape that closes the dialog and drops the edit
  // with it, an Escape that saves, an empty name that stores one instead of clearing the override, an open
  // rename that stops pausing the redraw, and a stored name with no `from`, which is what a summarizer added
  // later would read as fair game.
  await withPanel(async (c) => {
    const p = panelAgainst(c.base, c.cookie);
    p.drawPanel(c.reg.list(), c.ws.id);
    const rowOf = (id: string) => rowFor(p.byId.get("wslist")!, id);
    const open = () => rowOf(c.ws.id);
    const dialog = () => p.dialog();
    const name = () => c.reg.list().find((r) => r.id === c.ws.id)!.title;
    const key = (k: string) => ({ key: k, preventDefault: () => {} });
    const sheet = () =>
      under(dots(open()).rowacts).find((n) => n.className.split(" ").indexOf("sheet") >= 0);

    // IT IS IN THE MENU, beside the verbs that end things.
    assert(control(() => open(), "rename"), "a row can be renamed from its menu");
    // WHAT THE SHEET OFFERS with no rename open, for the comparison that follows one being opened.
    const menuVerbs = sheet()!.children.map((b) => b.textContent);
    assertEquals(dialog().box, undefined, "and nothing is open until you ask for one");

    // OPENING IT PUTS THE FIELD IN A DIALOG AT THE END OF THE BODY, holding the row's name — while the ROW
    // keeps showing that name. The two halves together are the change.
    control(() => open(), "rename")!.onclick!();
    const d = dialog();
    assert(d.box, "the field is in the dialog");
    assertStringIncludes(open().text(), name(), "the row still says its name");
    assertEquals(
      under(open()).some((n) => n.className === "rename"),
      false,
      "and the row holds no box: the dialog is not in it",
    );
    assertEquals(d.box!.value, name(), "the dialog opens holding the row's name");
    assertEquals(d.shown, true, "and it is shown");
    assert(
      d.cover!.parentNode === (p.document.body as unknown as ActEl),
      "it is a child of <body>, so nothing above it can size its field",
    );
    assertEquals(
      d.box!.getAttribute("id"),
      "renamebox",
      "with the id SHELL_CSS's phone rule names (#renamebox), so sheet and DOM cannot drift apart",
    );
    // FOCUS AND SELECTION, asked for on a LATER TICK — a browser will not focus a node that is not in the
    // document yet. The two are replaced here, synchronously, before the tick that runs them.
    let focused = 0;
    let selected = 0;
    d.box!.focus = () => {
      focused++;
    };
    d.box!.select = () => {
      selected++;
    };
    // SCROLLED AWAY FIRST, because the tick has to put it BACK: a browser shows the END of a name wider than
    // the field (select() focuses the end of the selection), so this is the line that makes the head visible.
    d.box!.scrollLeft = 99;
    await new Promise((r) => setTimeout(r, 20));
    assertEquals([focused, selected], [1, 1], "and the field is focused and selected to type over");
    assertEquals(d.box!.scrollLeft, 0, "with the field scrolled to the head of the name");
    // ANNOUNCED AS A DIALOG, named by its label, with the two ways out as real BUTTONS: a phone has no
    // Escape key, so a dialog whose only exit was a key would be a rename you cannot get out of.
    assertEquals(d.card!.getAttribute("role"), "dialog", "it says it is a dialog");
    assertEquals(d.card!.getAttribute("aria-modal"), "true", "and a modal one");
    assertEquals(
      d.card!.getAttribute("aria-labelledby"),
      d.title!.getAttribute("id"),
      "named by the title it shows",
    );
    assertEquals(d.title!.textContent, "session name", "which is the one word for this card");
    assertEquals(
      d.buttons.map((b) => b.textContent),
      ["cancel", "save"],
      "and the two controls are in every card's one order: cancel, then the action",
    );
    // THE MENU IS THE SAME MENU while a rename is open — no save/cancel branch is drawn into it any
    // more, because the dialog owns the verbs while it is up (and the sheet would be under the scrim).
    dots(open()).d.onclick!();
    assertEquals(
      sheet()!.children.map((b) => b.textContent),
      menuVerbs,
      "the sheet's verbs are unchanged while the dialog is open: no save/cancel branch is drawn into it",
    );
    dots(open()).d.onclick!();

    // THE REDRAW DOES NOT EAT IT — and does not even run: an open rename PAUSES the redraw (refreshPanel), or a
    // redraw three seconds in would move the row you are renaming. Asserted by IDENTITY: a redraw builds new
    // nodes, so the same node still being there is proof that nothing was drawn.
    d.box!.value = "  a better name  ";
    d.box!.oninput!();
    const drawnRow = open();
    await p.refreshPanel(c.ws.id);
    assert(open() === drawnRow, "the redraw is paused while the dialog is open");
    assertEquals(d.box!.value, "  a better name  ", "and the dialog keeps what you typed");
    assertEquals(dialog().shown, true, "with the dialog still open");
    p.drawPanel(c.reg.list(), c.ws.id);
    assertEquals(
      d.box!.value,
      "  a better name  ",
      "and a redraw for any other reason leaves it alone",
    );

    // AN IME'S OWN ENTER IS NOT A SAVE: both composers guard on this, and a candidate window sends Enter with
    // keyCode 229 when you choose a word.
    d.box!.onkeydown!({ key: "Enter", keyCode: 229, preventDefault: () => {} });
    await new Promise((r) => setTimeout(r, 20));
    assertEquals(dialog().shown, true, "an IME's Enter leaves the dialog open");
    assertEquals(name(), "remember me", "and saves nothing: it is still the fixture name");

    // ENTER SAVES: the server has it, and it is marked as the USER's — the field that keeps a summarizer
    // (added later) from overwriting a name somebody chose.
    d.box!.onkeydown!(key("Enter"));
    await new Promise((r) => setTimeout(r, 120));
    assertEquals(dialog().shown, false, "saving closes the dialog");
    assertEquals(name(), "a better name", "and the row shows it, normalized: " + name());
    assertEquals(
      readName(join(c.ws.path, ".loom", "sessions", c.ws.id, "conversation.jsonl"))?.from,
      "user",
      "stored as the user's name, which is what a summarizer must not overwrite",
    );

    // ESCAPE IS THE CANCEL (2026-11-28), in this dialog as in every other: the card has ONE behaviour, and this
    // REVERSES this dialog's own 2026-10-02 rule. What changed is not the risk but the CARD -- it is centred in
    // the visible area with both controls a thumb away from where the typing happens, and a rule that held in
    // four dialogs and not in the fifth is exactly the second behaviour this change exists to delete. Nothing is
    // stored, and the row keeps the name it had.
    p.drawPanel(c.reg.list(), c.ws.id);
    control(() => open(), "rename")!.onclick!();
    dialog().box!.value = "never saved";
    dialog().box!.oninput!();
    // THE FIELD OWNS ENTER AND NOTHING ELSE: Escape is the CARD's layer (escLayers), one listener on the
    // document, so the field's own handler spends no key at all.
    dialog().box!.onkeydown!(key("Escape"));
    await new Promise((r) => setTimeout(r, 20));
    assertEquals(dialog().shown, true, "the field's own handler does not spend Escape");
    // AND THE CARD'S LAYER DOES, from anywhere in it -- the field is not the only thing that can hold focus: a
    // keyboard user can Tab to cancel, and Escape means the same there.
    p.fire("keydown", { key: "Escape", preventDefault: () => {} });
    await new Promise((r) => setTimeout(r, 20));
    assertEquals(dialog().shown, false, "Escape closes the card");
    assertEquals(name(), "a better name", "and stores nothing");

    // CANCEL IS THAT SAME ACT AS A CONTROL, and it saves nothing.
    control(() => open(), "rename")!.onclick!();
    const held = dialog();
    held.box!.value = "typed before cancel";
    held.box!.oninput!();
    held.buttons.find((b) => b.textContent === "cancel")!.onclick!();
    await new Promise((r) => setTimeout(r, 30));
    assertEquals(dialog().shown, false, "cancel closes the dialog");
    assertEquals(name(), "a better name", "and cancel stores nothing");

    // **A PRESS ON THE BACKDROP DOES NOTHING AT ALL** (the owner, 2026-11-29). It used to be a third way to the
    // cancel, in every card: on a phone the keyboard covers the lower half of the card, so a stray tap on the band of
    // dimmed page around it is the easiest thing in the world -- and it silently threw away what had been typed,
    // which is what happened to him on `add a value`. There is nowhere it is needed: `cancel` is on the card, one
    // press away, under the thumb. So the card READS nothing from the backdrop, and this is the claim: still up, the
    // draft still in it, nothing written.
    //
    // AND **THE CARD WIRES NO MOUSEDOWN ON IT EITHER** (the bug of 2026-10-23: a mousedown cancelled on a subtree
    // that CONTAINS the field left the field dead to the mouse while it still took keys), so a press in the FIELD
    // reaches the browser untouched -- a mousedown's default action is what places the caret and what begins a
    // selection drag.
    control(() => open(), "rename")!.onclick!();
    const scrimCard = dialog();
    scrimCard.box!.value = "typed before scrim";
    scrimCard.box!.oninput!();
    const scrim = under(scrimCard.cover!).find((n) => n.className.split(" ")[0] === "dialogscrim")!;
    assert(scrim, "the card has a backdrop");
    assertEquals(scrim.onclick, undefined, "and nothing reads a press on it");
    assertEquals(scrim.onmousedown, undefined, "and nothing cancels a mousedown inside the card");
    let swallowed = false;
    scrimCard.box!.onmousedown?.({
      target: scrimCard.box,
      preventDefault: () => void (swallowed = true),
    });
    assert(
      swallowed === false,
      "a press in the FIELD is not cancelled: the caret lands where it was pressed, and a drag selects",
    );
    // THE PRESS A THUMB MAKES BY ACCIDENT, with a draft in the field: it is spent on nothing.
    scrim.onclick?.();
    await new Promise((r) => setTimeout(r, 30));
    assertEquals(dialog().shown, true, "a press on the backdrop does not close the card");
    assertEquals(dialog().box!.value, "typed before scrim", "and the draft is still in it");
    assertEquals(name(), "a better name", "and nothing is written by it");
    // AND THE CARD'S OWN CANCEL IS STILL THE WAY OUT: that is the press that closes it and drops the draft.
    dialog().cancel!.onclick!();
    await new Promise((r) => setTimeout(r, 30));
    assertEquals(
      dialog().shown,
      false,
      "cancel is the way out of that card, and it is on the card",
    );
    assertEquals(name(), "a better name", "and cancel stores nothing");

    // AN EMPTY NAME CLEARS THE OVERRIDE and goes back to the name the first request gives it — which is the
    // one the panel would derive anyway, so an empty save can never leave a row nameless. Saved with the
    // BUTTON here, so Save is driven as well as Enter.
    p.drawPanel(c.reg.list(), c.ws.id);
    control(() => open(), "rename")!.onclick!();
    const empty = dialog();
    empty.box!.value = "   ";
    empty.box!.oninput!();
    empty.buttons.find((b) => b.textContent === "save")!.onclick!();
    await new Promise((r) => setTimeout(r, 120));
    assertEquals(name(), "remember me", "the row goes back to the name its first request gives it");
    assertEquals(dialog().shown, false, "and Save closes the dialog");
  });
});

Deno.test("panel: Escape closes only the TOP layer — the drawer stays open under the card, and the card is the one layer every dialog registers", () => {
  // **ONE KEY, ONE LAYER** (2026-10-09). The bug this replaced, reproduced in Chrome at 390x844 first: with
  // the phone's drawer open and the rename dialog over it, ONE Escape closed the DRAWER — the thing BEHIND
  // the dialog the person was looking at — and left the dialog hanging over a page with no context, because
  // the drawer's own listener had no idea a dialog existed. Measured before: drawer "closed", dialog still
  // shown. After: drawer "open", dialog still shown — and with the dialog gone, the same press closes the
  // drawer, which is where the person was standing.
  //
  // THE RULE, and there is now ONE place that says it (escLayers, client/panel.js): a press reaches the
  // TOPMOST open layer and NOTHING BELOW IT. The dialog REFUSES the key — the edit it holds is stored
  // nowhere, so Save and Cancel are the two ways out — and a layer that refuses still TAKES the press,
  // because it is the top. Escaping that means the dialog passing the key down to the drawer, or a listener
  // of its own on any of these controls: two answers to one press, in whatever order they were added.
  const store = new Map<string, string>();
  const storage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  };
  const { document, byId, make, fire } = fakeDom();
  for (const id of ["menu", "panel", "scrim", "wslist", "panelmsg"]) byId.set(id, make("div"));
  const run = new Function(
    "document",
    "innerWidth",
    "location",
    "localStorage",
    PANEL_JS + "; return { drawPanel, escLayers };",
  );
  const { drawPanel, escLayers } = run(document, 390, AT, storage); // a phone: the list is a DRAWER
  const body = document.body;
  const dialog = () => dialogOf(body as unknown as ActEl);

  // THE TABLE, in one place, top first: nothing in it is derived from anything else — it is the ORDER,
  // written down, which is exactly what four listeners in three files could not be.
  assertEquals(
    escLayers.map((l: { name: string; rank: number }) => [l.name, l.rank]),
    // 70 IS THE AGENT MENU on a workspace row, which joins the table with the other two menus (card
    // t20261021-063446-f637): it hangs from a row INSIDE the drawer, so it paints over the drawer and Escape
    // spends itself on it before the drawer goes -- and under the app menu and the two dialogs above it.
    // **AND NOTHING FOR THE SETTINGS PAGE** (2026-11-24): it is not a layer. It is the drawer's SECOND PAGE, inside
    // `#panel`, so the drawer's own layer (60) is the one that hears Escape there and a press closes the drawer the
    // page lives in - there is no "settings" layer to spend the key on first, which is what the sheet needed.
    // **AND ONE LAYER FOR EVERY FORM ON THE PAGE** (2026-11-27): `provform` was the model's own dialog; the card is
    // the page's ONE modal now - every model, value and confirm form is in it - so the layer is the card, and the
    // prompts inside it are the card's business.
    [["dialog", 100], ["sessionmenu", 70], ["drawer", 60], ["provmenu", 40]],
    "the layers Escape can reach, ranked the way they paint",
  );

  drawPanel(ROWS, "api");
  const row = () =>
    byId.get("wslist")!.children.filter((n) => n.className !== "wsgap")[0] as unknown as ActEl;

  // THE DRAWER OPEN, and the dialog over it.
  byId.get("menu")!.onclick!();
  assertEquals(body.dataset.drawer, "open", "the list control opens the drawer on a phone");
  control(row, "rename")!.onclick!();
  assertEquals(dialog().shown, true, "and the rename dialog opens over it");

  // ONE PRESS, ONE LAYER, AND THE CARD IS THE TOP ONE: Escape is the card's cancel -- the same act as the cancel
  // control -- so a press at a card closes the card and the drawer the person was standing in stays open under it,
  // holding its place. The NEXT press has only the drawer left, and that is when it closes.
  fire("keydown", { key: "Escape" });
  assertEquals(dialog().shown, false, "a card closes on Escape, as its cancel control does");
  assertEquals(
    body.dataset.drawer,
    "open",
    "and the drawer UNDER it stays open: below the top layer, nothing closes",
  );
  fire("keydown", { key: "Escape" });
  assertEquals(
    body.dataset.drawer,
    "closed",
    "now the drawer is the top layer, and Escape closes it",
  );

  // AND THE MODEL CARD IS THE SAME CARD, so it is the same layer: one card, one rank, whatever it is asking. A
  // card that registered a layer of its own would be the second dialog this change exists to delete.
  byId.get("menu")!.onclick!();
  const model = () => dialogOf(body as unknown as ActEl);
  control(row, "model")!.onclick!();
  assertEquals(model().shown, true, "the model card opens over the drawer");
  assertEquals(
    model().title!.textContent,
    "session model",
    "with its own title and the one card's shape",
  );
  fire("keydown", { key: "Escape" });
  assertEquals(model().shown, false, "and Escape cancels it, as it cancels every card");
  assertEquals(body.dataset.drawer, "open", "so the drawer under it stays open too");
  fire("keydown", { key: "Escape" });
  fire("keydown", { key: "Escape" });
  assertEquals(
    body.dataset.drawer,
    "closed",
    "now the drawer is the top layer, and Escape closes it",
  );

  // AND A KEY THAT IS NOT ESC CHANGES NOTHING, which is the other half of "one key".
  byId.get("menu")!.onclick!();
  fire("keydown", { key: "a" });
  assertEquals(body.dataset.drawer, "open", "another key is not Esc");
  fire("keydown", { key: "Escape" });
  assertEquals(body.dataset.drawer, "closed", "and Esc still is");

  // THE APP MENU'S LAYER IS NOT IN THIS TABLE, and that is not a gap: it belongs to PAGE_JS, which only the
  // conversation page inlines, and it registers with this same function on the same stack (rank 80, over the
  // drawer). tests/web_app_test.ts holds the order with both of them open.
});

Deno.test("panel: TWO sessions may share a NAME, and everything still works", async () => {
  // **THE INVARIANT OF THIS CHANGE** (loom-hq/docs/session-naming.md rev 4): a name is a LABEL and never a KEY.
  // Two sessions called the same thing is the ordinary case, not a corner — you name sessions after what
  // they are about, and you come back to the same problem twice. So the name must not be a path, not a URL,
  // not an index, and not an identity anywhere: a row is reached by its ID, a verb is posted to the ID, and
  // the name is only ever TEXT ON SCREEN — including in the delete confirmation, which is the one place a
  // wrong guess is destructive.
  //
  // AND THE COLLISION IS MADE THE HONEST WAY: two sessions created by typing the SAME REQUEST, which is
  // exactly how a name is derived. Nothing here is contrived — this is what the feature does.
  //
  // WOULD BREAK: a verb keyed by title, a row found by matching its text, a delete confirmation that acted
  // on what it printed, or an id a rename could change.
  await withPanel(async (c) => {
    const SHARED = "fix the flaky test";
    const made: string[] = [];
    for (let i = 0; i < 2; i++) {
      const res = await fetch(c.base + "/apis/sessions", {
        method: "POST",
        headers: { "content-type": "application/json", cookie: c.cookie },
        body: JSON.stringify({ text: SHARED }),
      });
      const body = await res.json();
      assertEquals(res.status, 200, JSON.stringify(body));
      assertEquals(body.name, SHARED, "the session is named by the request that made it");
      made.push(body.id);
    }
    assertNotEquals(made[0], made[1], "two sessions, two ids");
    assertEquals(
      c.reg.list().filter((r) => r.title === SHARED).length,
      2,
      "and ONE name between them: " + JSON.stringify(c.reg.list().map((r) => [r.id, r.title])),
    );

    const p = panelAgainst(c.base, c.cookie);
    p.drawPanel(c.reg.list(), null);
    const rowOf = (id: string) => rowFor(p.byId.get("wslist")!, id);
    // BOTH ROWS, drawn from the same name: each links to ITS OWN id, and each offers both verbs.
    for (const id of made) {
      assert(
        under(rowOf(id)).some((n) => n.tag === "a" && n.href === "/session/" + id),
        id + "'s row is a link to " + id,
      );
      assertStringIncludes(rowOf(id).text(), SHARED, "and says the shared name");
      assert(control(() => rowOf(id), "delete"), "...and offers its own delete");
      assert(control(() => rowOf(id), "rename"), "...and its own rename");
      // Both menus are BUILT from the id, so opening one on a name that also names another row cannot
      // reach the other row's verbs.
      const sheet = under(dots(rowOf(id)).rowacts).filter((n) =>
        n.className.split(" ").indexOf("sheet") >= 0
      );
      assertEquals(sheet.length, 1, id + " has exactly one menu of its own");
    }

    // RENAMING ONE LEAVES THE OTHER ALONE — which is what says the verb is keyed by id and not by the name
    // that both rows are wearing.
    control(() => rowOf(made[0]), "rename")!.onclick!();
    const box = p.dialog().box!;
    box.value = "only mine";
    box.oninput!();
    box.onkeydown!({ key: "Enter", preventDefault: () => {} });
    await new Promise((r) => setTimeout(r, 150));
    assertEquals(
      c.reg.list().find((r) => r.id === made[0])!.title,
      "only mine",
      "the row you renamed is renamed",
    );
    assertEquals(
      c.reg.list().find((r) => r.id === made[1])!.title,
      SHARED,
      "and the one that shared its name is untouched — the name was never the key",
    );

    // AND THE DELETE: the confirmation PRINTS the name and the act is keyed by the id, so the session that
    // goes is the one whose ⋯ was pressed, and the one left standing is the other.
    p.drawPanel(c.reg.list(), null);
    const doomed = made[1];
    await control(() => rowOf(doomed), "delete")!.onclick!();
    await new Promise((r) => setTimeout(r, 200));
    assertEquals(p.asked.length, 1, "the confirmation was put to the person");
    assertStringIncludes(p.asked[0], SHARED, "and it names the session it is about");
    assertEquals(
      p.asked[0],
      "Delete " + SHARED + "?\n\nIts conversation is archived — nothing said is lost.\n\n" +
        "Its agent is running and will be stopped.",
      "and it says what happens, in the one line that matters",
    );
    assertEquals(
      c.reg.list().some((r) => r.id === doomed),
      false,
      "the row whose menu was used is gone",
    );
    assertEquals(
      c.reg.list().some((r) => r.id === made[0]),
      true,
      "and the session that shared the name is still there",
    );
  });
});

// A READ THAT MEETS AN EXPIRED COOKIE MUST NOT RELOAD THE PAGE (2026-10-06, when it was the poll).
//
// The report (Xiaohu): "loombot 页面有时候会自己刷新一下". The chain, measured end to end in Safari against a
// spawned loombot at 390x844 and at 1280x848: the session cookie's Max-Age is fifteen minutes
// (SESSION_TTL_MS, loombot/sessions.ts); this read is a fetch() with a bare-star Accept, so the
// guard answers a 401 rather than a 303 to the door (loombot/auth.ts, wantsHtml); and the panel answered that
// 401 with a FULL PAGE NAVIGATION to /pairing. The door then signed the device back in silently and returned
// to the same screen - which is what "the page refreshed itself" looked like from the outside, and what it
// cost was every unsubmitted keystroke in the composer.
//
// The three cases below are the rule, and each is written to be killed by the code it replaces:
//
//   a 401 with a device this browser can sign with  -> NO navigation, and both door calls happen
//   a renewal that worked                           -> the read keeps running, and it draws
//   a device the door REFUSES (or none at all)      -> the door is the only answer, so go there
//
// MUTANT: put `location.href = '/pairing?next=' + ...` back at the top of the 401 path and the first two
// fail; drop the challenge/session calls and the first fails; navigate on the FIRST 401 and the second
// fails; never navigate at all and the third fails.

/** IndexedDB, as much of it as the device key needs, over a plain map - never Deno's real one. */
function deviceStore(held: Map<string, unknown>) {
  const request = (fn: () => unknown) => {
    const r: Record<string, unknown> = {};
    // A request settles on a MICROTASK, as the real one does, so the caller's `.onsuccess` is always
    // assigned by the time it is called.
    queueMicrotask(() => {
      try {
        r.result = fn();
        (r.onsuccess as (() => void) | undefined)?.();
      } catch (e) {
        r.error = e;
        (r.onerror as (() => void) | undefined)?.();
      }
    });
    return r;
  };
  const db = {
    transaction: () => ({
      objectStore: () => ({
        get: (key: string) => request(() => held.get(key)),
        put: (value: unknown, key: string) => request(() => void held.set(key, value)),
      }),
    }),
  };
  return { open: () => request(() => db) };
}

/**
 * THE PANEL AT THE SECOND ITS COOKIE HAS GONE: the real `refreshPanel`, a real P-256 device key, and a fake
 * fetch that answers what the server answers.
 *
 * `document`, `fetch` and `location` are parameters because the panel's script calls them as free variables
 * and Deno is neither a browser nor a window. `clearInterval` is a parameter because the ONLY way this page
 * stops its own timer is through it, so recording it is how "the timer is still running" becomes observable - and
 * `setTimer`/`getTimer` reach the script's own `panelTimer`, which the page (not PANEL_JS) sets.
 */
function expiredCookie(opts: {
  answers: (path: string) => { status: number; value?: unknown };
  stored?: { key: unknown; id: string } | null;
  pathname?: string;
}) {
  const { document, byId, make } = fakeDom();
  for (const id of ["panel", "menu", "wsbody", "wslist", "panelmsg"]) byId.set(id, make("div"));
  const calls: string[] = [];
  const fetchFn = (url: string) => {
    calls.push(url);
    const answer = opts.answers(url);
    return Promise.resolve({
      status: answer.status,
      ok: answer.status >= 200 && answer.status < 300,
      json: () => Promise.resolve(answer.value ?? null),
    });
  };
  const location = { href: "", pathname: opts.pathname ?? "/settings", search: "" };
  const stopped: number[] = [];
  const held = new Map<string, unknown>(opts.stored ? [["self", opts.stored]] : []);
  const run = new Function(
    "document",
    "innerWidth",
    "fetch",
    "location",
    "confirm",
    "indexedDB",
    "crypto",
    "clearInterval",
    PANEL_JS +
      "; return { refreshPanel: refreshPanel, setTimer: function (t) { panelTimer = t; }," +
      " getTimer: function () { return panelTimer; } };",
  );
  const api = run(
    document,
    1280,
    fetchFn,
    location,
    () => false,
    deviceStore(held),
    crypto,
    (id: number) => void stopped.push(id),
  ) as {
    refreshPanel: (currentId: string | null) => Promise<void>;
    setTimer: (t: number) => void;
    getTimer: () => number | null;
  };
  return { byId, calls, location, stopped, held, ...api };
}

Deno.test("panel: a 401 signs the device back in, and NEVER moves the page", async () => {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, [
    "sign",
    "verify",
  ]);
  let sessionReads = 0;
  const rig = expiredCookie({
    stored: { key: pair.privateKey, id: "dev-1" },
    answers: (path) => {
      if (path === "/apis/sessions") {
        return { status: ++sessionReads === 1 ? 401 : 200, value: ROWS };
      }
      if (path === "/pairing/challenge") return { status: 200, value: { nonce: "bm9uY2U" } };
      if (path === "/pairing/session") return { status: 200, value: { next: "/settings" } };
      throw new Error("unexpected call: " + path);
    },
  });
  await rig.refreshPanel(null);

  assertEquals(
    rig.location.href,
    "",
    "a background read must never assign to location - that IS the reload Xiaohu saw",
  );
  assertEquals(
    rig.calls,
    // **AND THE PAGE'S OWN TWO READS COME FIRST, ONCE**: this rig stands on `/settings`, so the settings page is
    // showing at load and asks the machine for the model and for the sensitive list - the same two reads a press on
    // `Settings` makes (2026-11-24).
    [
      "/apis/provider",
      "/apis/pii",
      "/apis/sessions",
      "/pairing/challenge",
      "/pairing/session",
      "/apis/sessions",
    ],
    "the 401 is answered by signing back in and repeating the request",
  );
  assertEquals(
    rig.byId.get("wslist")!.children.length,
    2,
    "and the panel drew the answer the renewal bought, without waiting for the next tick",
  );
});

Deno.test("panel: a renewal that worked leaves the read running, and the next read is one too", async () => {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, [
    "sign",
    "verify",
  ]);
  let sessionReads = 0;
  const rig = expiredCookie({
    stored: { key: pair.privateKey, id: "dev-1" },
    answers: (path) => {
      if (path === "/apis/sessions") {
        return { status: ++sessionReads === 1 ? 401 : 200, value: ROWS };
      }
      if (path === "/pairing/challenge") return { status: 200, value: { nonce: "bm9uY2U" } };
      if (path === "/pairing/session") return { status: 200, value: { next: "/settings" } };
      throw new Error("unexpected call: " + path);
    },
  });
  rig.setTimer(7);
  await rig.refreshPanel(null);
  assertEquals(rig.stopped, [], "the timer was NOT stopped: the session is good again");
  assertEquals(rig.getTimer(), 7, "and the handle the page set is untouched");

  const before = rig.calls.length;
  await rig.refreshPanel(null);
  assertEquals(
    rig.calls.length,
    before + 1,
    "the next read is an ordinary one: " + rig.calls.join(" "),
  );
  assertEquals(rig.calls[rig.calls.length - 1], "/apis/sessions");
  assertEquals(rig.location.href, "", "and it still moved nothing");
});

Deno.test("panel: the page leaves for the door only when nothing here can sign back in", async () => {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, [
    "sign",
    "verify",
  ]);
  // (a) THE DEVICE IS REFUSED - revoked, or a table this loombot no longer has.
  const refused = expiredCookie({
    stored: { key: pair.privateKey, id: "dev-1" },
    answers: (path) => {
      if (path === "/apis/sessions") return { status: 401, value: null };
      if (path === "/pairing/challenge") {
        return { status: 401, value: { error: "That code was not accepted." } };
      }
      throw new Error("unexpected call: " + path);
    },
  });
  refused.setTimer(7);
  await refused.refreshPanel(null);
  assertEquals(
    refused.calls,
    ["/apis/provider", "/apis/pii", "/apis/sessions", "/pairing/challenge"],
    "the device was tried, and the refusal is where it stopped",
  );
  assertEquals(
    refused.location.href,
    "/pairing?next=%2Fsettings",
    "and ONLY then does the page move, carrying where it was",
  );
  assertEquals(refused.stopped, [7], "with the timer stopped on the way out");

  // (b) THERE IS NO DEVICE AT ALL - a browser this key was never in. Nothing can be signed, so the door is
  // the only answer; that is the same rule as (a) and not a second one.
  const bare = expiredCookie({
    stored: null,
    answers: (path) => {
      if (path === "/apis/sessions") return { status: 401, value: null };
      throw new Error("unexpected call: " + path);
    },
  });
  await bare.refreshPanel(null);
  assertEquals(
    bare.calls,
    ["/apis/provider", "/apis/pii", "/apis/sessions"],
    "nothing was attempted: there is nothing to sign with",
  );
  assertEquals(
    bare.location.href,
    "/pairing?next=%2Fsettings",
    "and the door is still the only answer",
  );
});

// ---------------------------------------------------------------------------------------------------------
// THE SESSION'S OWN MODEL, from the row (Xiaohu, 2026-10-11: the middle path - a session may name its own
// model, and it takes effect at that session NEXT START).
//
// THE SERVER HALF LANDED IN 8db7dd2: the choice is one small file beside the conversation (registry.ts
// MODEL_FILE / modelFile / readChosenModel / setModel, read in adopt), setModel validates through the SAME
// resolution a start makes and returns the resolver own words, and sessionProvider({home, model}) prefers
// the stored choice and falls back when it no longer resolves. THIS IS THE BUTTON, and it is driven the way
// the rename path is: the item in the row menu, then the dialog read off <body>, then the EFFECT checked on
// the real server - a fake fetch could pass while the button pointed at the wrong URL.
// ---------------------------------------------------------------------------------------------------------

/**
 * A REAL server over a REAL config file, wired the way `main` wires it.
 *
 * A HOME of its own for two reasons, and both matter to this button: the picker candidates come from
 * GET /apis/provider - the SAME source the settings page draws its list from, read on the server, never out of
 * the config file by the page - and the save is validated against the same file a start resolves through.
 */
async function withModelPanel(
  fn: (c: {
    reg: Registry;
    base: string;
    cookie: string;
    home: string;
    ws: { id: string; path: string };
  }) => Promise<void>,
): Promise<void> {
  const home = await scratchDir("loombot-panel-model-");
  const workdir = join(home, "w");
  await Deno.mkdir(workdir, { recursive: true });
  const scriptFile = join(home, "s.json");
  await Deno.writeTextFile(scriptFile, JSON.stringify([{ final: "ACK" }]));
  // TWO CONFIGURED MODELS, written the way the settings page writes them: an entry carrying a protocol and
  // its model, and a `default` naming one of them. The second is openai and is never called - setModel
  // makes no live request, it resolves.
  writeConfig({
    default: "big",
    providers: {
      big: { protocol: "scripted", model: scriptFile },
      small: { protocol: "openai", model: "gpt-small", baseUrl: "http://127.0.0.1:9/v1" },
    },
  }, { home });
  const parsed = parseLoombotArgv([]);
  if (parsed.kind !== "ok") throw new Error("this argv must parse");
  const reg = new Registry({
    home,
    workdir,
    // THE SAME WIRING main USES, which is what makes `reg.model(id)` answer what a restart would use.
    sessionOptions: sessionOptionsFor(parsed.args.agent, { home }),
  });
  const made = reg.create(workdir);
  if (!made.ok) throw new Error(made.reason);
  const ws = { id: made.sess.id, path: workdir };
  const convo = join(workdir, ".loom", "sessions", ws.id, "conversation.jsonl");
  await Deno.mkdir(join(workdir, ".loom", "sessions", ws.id), { recursive: true });
  await appendSession(convo, [{ role: "user", from: "human", content: "choose my model" }]);
  const srv = serveRegistry(reg, 0, { ...AUTH, scope: home, home });
  const base = "http://127.0.0.1:" + (srv.addr as Deno.NetAddr).port;
  try {
    await fn({ reg, base, cookie: await sessionCookie(home), home, ws });
  } finally {
    await srv.shutdown();
    await reg.closeAll();
    clearProviderRegistry();
    await Deno.remove(home, { recursive: true }).catch(() => {});
  }
}

/**
 * THE MARK A CANDIDATE CARRIES: the page's check glyph, or nothing.
 *
 * IT WAS A WORD (`chosen`), upper-cased and letter-spaced, drawn under the row as a badge; the owner struck it
 * on 2026-11-28 - "its CHOSEN badge (a check in the reserved cell)" - so a candidate now wears the settings
 * page's model row exactly: one glyph in a RESERVED 1em cell, and the picked row's name takes the weight.
 * `running` is no longer a word either: it is the row's dashed hairline plus the one line under the list, which
 * says "Running X - switches to Y at its next turn" in exactly the case where the two are different models.
 */
/** THE PRESS INSIDE A ROW (2026-12-02): a candidate is a row now, and what a reader lands on - and what carries the
 * radio's own state - is the `.ws` inside it. */
function pressOf(row: ActEl): ActEl {
  // THE ROW'S PRESS IS ITS ONE `ws` ELEMENT, and a row that IS the press answers itself.
  if (row.className.split(" ").indexOf("ws") >= 0) return row;
  return under(row).find((n) => n.className.split(" ").indexOf("ws") >= 0) ?? row;
}
function markOf(o: ActEl): string {
  const cell = under(o).find((n) => n.className.split(" ")[0] === "modelpick");
  return cell ? cell.textContent : "";
}
/** Words in a string, with the list separator a meta line uses ('·') skipped rather than counted. */
function countWords(s: string): number {
  return s.split(/\s+/).filter((w) => w !== "" && w !== "·").length;
}
/**
 * THE DIALOG'S OWN WORDS, COUNTED (card t20261109-101443-b052). Concise is part of that card's acceptance --
 * the owner asked for FEWER words -- so the count is asserted, and it is counted rather than eyeballed.
 *
 * WHAT IS COUNTED: everything a person reads in the card except the session's own name (the `who` line, which
 * is the name from the row) -- the title, the sentence, the difference line, each candidate's name and its
 * three-facts line and its one word, and the two buttons.
 * WHAT IS NOT: `title` attributes (hover text, not words on the page) and the refusal line, which is the
 * SERVER's sentence when it is there and empty when it is not.
 */
function dialogWords(card: ActEl): number {
  const parts: ActEl[] = [under(card).find((n) => n.getAttribute("id") === "dialogtitle")]
    .filter(
      (n) => !!n,
    );
  for (const el of under(card)) {
    const first = el.className.split(" ")[0];
    if (first === "modelnote" || first === "modelrun") parts.push(el);
    if (el.tag === "button") parts.push(el);
  }
  return parts.reduce((n, el) => n + countWords(el.text()), 0);
}
/** THE MODEL FILE, where the choice lives: one line, beside the conversation. */
function modelFileOf(c: { ws: { id: string; path: string } }): string {
  return join(c.ws.path, ".loom", "sessions", c.ws.id, "model");
}

/**
 * THE DIALOG'S TWO REQUESTS ARE WAITED FOR BY THEIR EFFECT, NEVER BY A CLOCK (measured 2026-11-09).
 *
 * Opening the picker is a GET for the candidates and saving it is a POST, and this file used to follow each
 * press with `modelTick`, a fixed 150ms sleep. That is the same bet `until` above was written to replace
 * (`onclick` drops its promise, so there is nothing to await), and it is a bet on THIS MACHINE: the
 * candidate list and the save's answer are two round trips, and a machine under a `--parallel` suite can
 * take longer than 150ms over them - at which point the assertion reads the dialog as it was BEFORE the
 * answer. That is the shape of card t20261109-094547-6ea7, where the refusal test below ('a model the
 * server refuses') was red inside a full suite and green alone in 550ms; NOT REPRODUCED on demand (10 runs
 * under 12 CPU spinners were green), so this removes the clock rather than a failure that was caught.
 * Each press is now followed by `until` on the fact the next assertion needs: the candidate list drawn, the
 * refusal's line filled in, or the panel's own 'when it next starts' line, which the page writes on the
 * success path AFTER it closes the dialog.
 *
 * TWO PRESSES NEED NO WAIT AT ALL, and they are named where they happen: picking a candidate and cancelling
 * are synchronous in `client/panel.js` (`modelChoice`'s onclick redraws, `runPanelVerb`'s model-cancel closes),
 * so a sleep there only made the test slower.
 */

Deno.test("panel: a row MODEL item opens a picker drawn from the settings page own list, and the dialog says WHEN the change lands", async () => {
  // THE BUTTON HALF. WOULD BREAK: a candidate list the page read out of the config file itself (it has no
  // business there, and a second vocabulary for what a model is), a POST keyed by the NAME instead of the id
  // (two sessions may share a name), a dialog that claims the change moves a running session, a dialog that
  // claims a child agent follows the session model, and a pick that cannot be undone - which is why the
  // machine default is one of the candidates.
  await withModelPanel(async (c) => {
    const p = panelAgainst(c.base, c.cookie);
    p.drawPanel(c.reg.list(), c.ws.id);
    const rowOf = (id: string) => rowFor(p.byId.get("wslist")!, id);
    const open = () => rowOf(c.ws.id);
    const dialog = () => dialogOf(p.document.body as unknown as ActEl);
    const modelFile = modelFileOf(c);

    // IN THE MENU, beside the verbs a row already offers, and nothing opens until it is asked for.
    assert(control(() => open(), "model"), "a row can choose its model from its menu");
    assertEquals(dialog().cover, undefined, "and no card exists until you ask for one");

    control(() => open(), "model")!.onclick!();
    await until(() => dialog().options.length === 3);
    const d = dialog();
    assertEquals(d.shown, true, "the dialog opens over the page");
    assert(
      d.cover!.parentNode === (p.document.body as unknown as ActEl),
      "it is a child of <body>, so the row cannot size or clip it",
    );
    assertStringIncludes(
      open().text(),
      "choose my model",
      "and the row keeps saying which session it is",
    );
    // THE CANDIDATES COME FROM THE SAME SOURCE THE SETTINGS PAGE DRAWS ITS LIST FROM: GET /provider.
    assertEquals(
      d.options.map((o) => o.getAttribute("data-spec")),
      ["", "big", "small"],
      "the machine default first, then the configured models, in the settings page own order",
    );
    assertEquals(
      d.chosen.map((o) => o.getAttribute("data-spec")),
      [""],
      "the session has no choice of its own yet, so the machine default is the one marked",
    );
    // MARKED THE WAY THE SETTINGS PAGE MARKS ITS RUNNING ROW (2026-11-28): the ✓ in the reserved cell, and the
    // class, and the row's name in the heavier weight - not a word, because the row has no other words.
    assertEquals(
      markOf(d.chosen[0]!),
      "✓",
      "the pick carries the page's one glyph, in the cell every row reserves",
    );
    assertEquals(
      pressOf(d.chosen[0]!).getAttribute("aria-checked"),
      "true",
      "the radio's own state is the pick, which is what a screen reader hears",
    );
    // AND NO RUNNING MARK, because this session has no agent: `registry.model(id)` would answer what a
    // RESTART would use, and a mark drawn from that is the guess the card forbids.
    assertEquals(d.running, [], "a session that is not running carries no running mark");
    assertEquals(d.line!.textContent, "", "and nothing to explain");

    // THE WORDS, and they are the point of the card: WHEN it lands -- ONE sentence of it.
    assertEquals(
      d.note!.textContent,
      "Applies the next time this session starts.",
      "one sentence, and it is the card's own: nothing is running, so there is no turn to name",
    );
    // THE MECHANISM'S THREE SENTENCES ARE GONE, and the child-agent caveat with them: it is a note about the
    // FEATURE (a child may name its own provider, tests/subagent_provider_test.ts) and belongs with its
    // documentation, not in a modal about one session.
    assertEquals(
      /child agent|Nothing running changes now|Takes effect when/.test(d.note!.textContent),
      false,
      "no paragraph of mechanism in the dialog",
    );
    // AND THE COUNT IS PART OF THE ACCEPTANCE (the owner asked for FEWER words): three candidates and the two
    // buttons, counted -- see `dialogWords` for what is in and what is out. It was 44 before this card and 34
    // before the badge became a glyph; 33 now, because the word `chosen` is GONE and a check mark is not a word
    // (the count reads textContent, where the glyph merges into the name beside it).
    assertEquals(
      dialogWords(d.card!),
      33,
      "the dialog's own words, counted",
    );

    // PICK, THEN SAVE.
    const pickS = d.options.find((o) => o.getAttribute("data-spec") === "small")!;
    pressOf(pickS).onclick!();
    assertEquals(
      dialog().chosen.map((o) => o.getAttribute("data-spec")),
      ["small"],
      "the pick is drawn before it is sent",
    );
    dialog().buttons.find((b) => b.textContent === "save")!.onclick!();
    await until(() => (p.byId.get("panelmsg")?.textContent ?? "").includes("at its next turn"));
    assertEquals(dialog().shown, false, "saving closes the dialog");
    assertEquals(await Deno.readTextFile(modelFile), "small\n", "one line beside the conversation");
    assertEquals(
      c.reg.model(c.ws.id),
      "small:gpt-small@http://127.0.0.1:9/v1",
      "and this session next start is that model, resolved the way a start resolves it",
    );
    assertStringIncludes(
      p.byId.get("panelmsg")!.textContent,
      "at its next turn",
      "the panel says when the change lands - the TURN, which is where a choice is actually adopted",
    );

    // AND IT REMEMBERS: the choice is on the row, so opening the dialog again marks the PICK it now holds.
    // (It is the position of the picker - not a claim that a running agent is on it, which is the bug this
    // card fixed: the two are two marks now.)
    p.drawPanel(c.reg.list(), c.ws.id);
    control(() => open(), "model")!.onclick!();
    await until(() => dialog().options.length === 3);
    assertEquals(
      dialog().chosen.map((o) => o.getAttribute("data-spec")),
      ["small"],
      "the stored choice is the one marked",
    );
    // CANCEL WRITES NOTHING: one of the two ways out, and the one that leaves the choice alone.
    pressOf(dialog().options.find((o) => o.getAttribute("data-spec") === "big")!).onclick!();
    dialog().buttons.find((b) => b.textContent === "cancel")!.onclick!();
    // NO WAIT: cancel is synchronous in the page (`runPanelVerb` model-cancel closes the dialog).
    assertEquals(dialog().shown, false, "cancel closes the dialog");
    assertEquals(await Deno.readTextFile(modelFile), "small\n", "and cancel stores nothing");
  });
});

Deno.test("panel: a running session's dialog marks the PICK and what it is RUNNING as two facts, and the difference in one line", async () => {
  // THE BUG THIS CARD IS (t20261109-101443-b052). `in force` was written on the session's CHOSEN spec, so once
  // a change had landed the dialog said the NEW pick was in force while the agent still ran the old model --
  // the confusion the picker exists to prevent, manufactured by the picker.
  // WOULD BREAK: a running mark drawn from `chosenModel` (it would sit on the pick and say nothing), a running
  // mark on a session with no worker (`model(id)` answers what a restart WOULD use -- a guess), the line
  // missing when the two differ, and the line present when they agree.
  await withModelPanel(async (c) => {
    const p = panelAgainst(c.base, c.cookie);
    // A REAL AGENT, on the file's default: withModelPanel writes `default: 'big'`.
    const agent = await c.reg.open(c.ws.id);
    assertEquals(
      c.reg.modelLabel(c.ws.id),
      "big",
      "the fixture's default is what this session is on",
    );
    p.drawPanel(c.reg.list(), c.ws.id);
    const rowOf = (id: string) => rowFor(p.byId.get("wslist")!, id);
    const open = () => rowOf(c.ws.id);
    const dialog = () => dialogOf(p.document.body as unknown as ActEl);
    const specs = (l: ActEl[]) => l.map((o) => o.getAttribute("data-spec"));

    control(() => open(), "model")!.onclick!();
    await until(() => dialog().options.length === 3);
    // THE NO-CHOICE CASE, ON A RUNNING SESSION: the pick is 'the machine default' and it IS what runs, so there
    // is ONE mark and nothing to explain -- and the mark on the ENTRY it resolves to is absent, because a pick
    // of the default and the entry it names are one model, not two facts (`modelMarks` decides agreement for
    // the whole list, which is what makes this true however the two are spelled).
    assertEquals(specs(dialog().chosen), [""], "the pick is the machine default");
    assertEquals(
      dialog().running,
      [],
      "and it IS the machine default, so there is no second mark to draw",
    );
    assertEquals(
      markOf(dialog().options.find((o) => o.getAttribute("data-spec") === "big")!),
      "",
      "the entry the default names is not marked as a second fact",
    );
    assertEquals(dialog().line!.textContent, "", "nothing to explain");
    assertEquals(
      markOf(dialog().chosen[0]!),
      "✓",
      "the pick is the glyph, and it is the only mark",
    );
    assertEquals(
      dialog().note!.textContent,
      "Applies from this session's next turn.",
      "a running session switches at its TURN, and this dialog is open over exactly that session",
    );

    // A PICK THE SESSION IS NOT ON: the marks split, and the difference is said once.
    pressOf(dialog().options.find((o) => o.getAttribute("data-spec") === "small")!).onclick!();
    const d = dialog();
    assertEquals(specs(d.chosen), ["small"], "the pick moved");
    assertEquals(specs(d.running), ["big"], "and what is running did not");
    assertEquals(markOf(d.options.find((o) => o.getAttribute("data-spec") === "small")!), "✓");
    assertEquals(
      markOf(d.options.find((o) => o.getAttribute("data-spec") === "big")!),
      "",
      "and what is running carries no word of its own: the hairline and the line under the list say it",
    );
    assertEquals(
      pressOf(d.options.find((o) => o.getAttribute("data-spec") === "small")!).getAttribute(
        "aria-checked",
      ),
      "true",
      "the radio state is the pick's, and the running mark is not said there",
    );
    assertEquals(
      pressOf(d.options.find((o) => o.getAttribute("data-spec") === "big")!).getAttribute(
        "aria-checked",
      ),
      "false",
      "a running candidate that is not the pick is not the radio's state",
    );
    assertEquals(
      d.line!.textContent,
      "Running big - switches to small at its next turn.",
      "ONE line, and it names both facts",
    );

    // SAVED: the machine holds the choice, and nothing running moved.
    d.buttons.find((b) => b.textContent === "save")!.onclick!();
    await until(() => (p.byId.get("panelmsg")?.textContent ?? "").includes("at its next turn"));
    assertEquals(await Deno.readTextFile(modelFileOf(c)), "small\n");
    assertEquals(
      c.reg.modelLabel(c.ws.id),
      "big",
      "a choice is not a switch: nothing running moved",
    );
    assertEquals(
      agent.rollout.root?.providerSpec?.startsWith("big:"),
      true,
      "the live root is still on the entry it started with",
    );
    // AND THE ROW IS WHERE THE PAGE GOT THAT: the machine's own answer, not a resolution for a closed session.
    const row =
      (await (await fetch(c.base + "/apis/sessions", { headers: { cookie: c.cookie } })).json())
        .find((r: { id: string }) => r.id === c.ws.id);
    assertEquals(row.chosenModel, "small", "the choice travels as the choice");
    assertEquals(
      row.runningModel,
      "big",
      "and what it is on travels beside it, from the live root",
    );

    // REOPENED FROM A FRESH ROW: the two marks and the line are still the truth.
    p.drawPanel(c.reg.list(), c.ws.id);
    control(() => open(), "model")!.onclick!();
    await until(() => dialog().options.length === 3);
    assertEquals(specs(dialog().chosen), ["small"]);
    assertEquals(specs(dialog().running), ["big"]);
    assertEquals(dialog().line!.textContent, "Running big - switches to small at its next turn.");
  });
});

Deno.test("panel: a running session whose choice IS what it runs carries one mark and no line", async () => {
  // THE AGREEING CASE, and the other half of the card: one mark, no sentence. WOULD BREAK a running mark that
  // is drawn whenever a session is running (the two marks would say one thing twice, which is the length the
  // owner asked to remove) and a line that is drawn on a difference that is not there.
  await withModelPanel(async (c) => {
    const p = panelAgainst(c.base, c.cookie);
    await c.reg.open(c.ws.id);
    // A CHOICE THAT IS WHAT IT STARTED ON: 'big' is the file's default, so this session owns the choice and is
    // already running it.
    assertEquals(await c.reg.setModel(c.ws.id, "big"), { ok: true });
    p.drawPanel(c.reg.list(), c.ws.id);
    const rowOf = (id: string) => rowFor(p.byId.get("wslist")!, id);
    const dialog = () => dialogOf(p.document.body as unknown as ActEl);
    control(() => rowOf(c.ws.id), "model")!.onclick!();
    await until(() => dialog().options.length === 3);
    const d = dialog();
    assertEquals(d.chosen.map((o) => o.getAttribute("data-spec")), ["big"]);
    assertEquals(d.running, [], "ONE mark: the pick and the running fact are one model");
    assertEquals(markOf(d.chosen[0]!), "✓");
    assertEquals(d.line!.textContent, "", "and nothing to explain");
  });
});

Deno.test("panel: a session with no worker has no running mark on any row, and the row carries no running fact", async () => {
  // 'NEVER GUESSED' is the card's own word, and this is what it means at the source: `registry.model(id)` for a
  // CLOSED session answers what a restart would use, so a row field named running must simply be ABSENT --
  // and a dialog that marked it anyway would be claiming a fact about a worker that does not exist.
  await withModelPanel(async (c) => {
    const p = panelAgainst(c.base, c.cookie);
    p.drawPanel(c.reg.list(), c.ws.id);
    const rowOf = (id: string) => rowFor(p.byId.get("wslist")!, id);
    const dialog = () => dialogOf(p.document.body as unknown as ActEl);
    assertEquals(
      c.reg.list().find((r) => r.id === c.ws.id)!.runningModel,
      undefined,
      "the row says nothing about running, because nothing is",
    );
    // AND A CHOICE MADE TO A CLOSED SESSION IS THE ONE FACT THERE IS: chosen, no running mark, no line.
    assertEquals(await c.reg.setModel(c.ws.id, "small"), { ok: true });
    p.drawPanel(c.reg.list(), c.ws.id);
    control(() => rowOf(c.ws.id), "model")!.onclick!();
    await until(() => dialog().options.length === 3);
    const d = dialog();
    assertEquals(d.chosen.map((o) => o.getAttribute("data-spec")), ["small"]);
    assertEquals(d.running, [], "no running mark on any row");
    assertEquals(d.line!.textContent, "");
    assertEquals(
      d.note!.textContent,
      "Applies the next time this session starts.",
      "a closed session has no turn until it starts again",
    );
  });
});

Deno.test("panel: a model the server refuses is shown in the resolver own words, in the dialog, and nothing is written", async () => {
  // THE PAGE LIST CAN BE OUT OF DATE - the entry deleted from the settings page in another tab, the file
  // hand-edited - so the server is the only judge, and a refusal has to REACH the person. It arrives as the
  // resolver OWN sentence (registry.setModel returns it verbatim, routes.ts passes it on as `reason`), never
  // as a word this page invented, and the dialog stays up so another candidate can be picked without going
  // back to the menu. WOULD BREAK: a silent no-op, a dialog that shuts on a refusal, and a page that put its
  // own words over the resolver ones.
  await withModelPanel(async (c) => {
    const p = panelAgainst(c.base, c.cookie);
    p.drawPanel(c.reg.list(), c.ws.id);
    const rowOf = (id: string) => rowFor(p.byId.get("wslist")!, id);
    const open = () => rowOf(c.ws.id);
    const dialog = () => dialogOf(p.document.body as unknown as ActEl);
    const modelFile = modelFileOf(c);

    control(() => open(), "model")!.onclick!();
    await until(() => dialog().options.length === 3);
    assertEquals(dialog().shown, true, "the dialog is up, holding the list it fetched");
    // THE ENTRY GOES WHILE THE DIALOG IS OPEN: what the page holds is now stale, which is the ordinary way
    // this happens.
    writeConfig({
      default: "big",
      providers: { big: { protocol: "scripted", model: join(c.home, "s.json") } },
    }, { home: c.home });
    pressOf(dialog().options.find((o) => o.getAttribute("data-spec") === "small")!).onclick!();
    dialog().buttons.find((b) => b.textContent === "save")!.onclick!();
    await until(() => (dialog().msg?.textContent ?? "") !== "");
    assertEquals(
      dialog().shown,
      true,
      "a refusal leaves the dialog open, with the list still there",
    );
    const msg = dialog().msg!.text();
    assertStringIncludes(msg, "small", "the resolver own message says what was asked for");
    assertStringIncludes(msg, "Entries: big", "and what the file does have");
    assertEquals(existsSync(modelFile), false, "a refused choice writes no file at all");
    // AND THE SAME DIALOG CAN STILL BE USED: a candidate that does resolve goes through, so a refusal is
    // not a dead end.
    pressOf(dialog().options.find((o) => o.getAttribute("data-spec") === "big")!).onclick!();
    dialog().buttons.find((b) => b.textContent === "save")!.onclick!();
    await until(() => (p.byId.get("panelmsg")?.textContent ?? "").includes("at its next turn"));
    assertEquals(dialog().shown, false, "a good pick after a refusal still saves");
    assertEquals(
      await Deno.readTextFile(modelFile),
      "big\n",
      "and it is the choice that was stored",
    );
  });
});

Deno.test("panel: the mark that says which page you are on is MOVED, not added", async () => {
  // MEASURED 2026-10-21 over the relay: press a sidebar link, then close settings, and the sidebar showed
  // TWO current entries - the one just pressed and the one whose page had been navigated away from. On a
  // plain navigation the arriving document clears it; over the relay this panel lives in a frame, and a
  // navigation inside that frame does not replace the sidebar, so a mark that was only ever ADDED stayed.
  const src = await Deno.readTextFile(new URL("../client/panel.js", import.meta.url));
  assertStringIncludes(
    src,
    'for (const other of document.querySelectorAll("#panel .open.current"))',
  );
  assertStringIncludes(src, 'other.classList.remove("current")');
});

Deno.test("panel: a re-read asked for while one is in flight is ONE more read, and its caller waits for it", async () => {
  // THE PROPERTY THE GUARD HAS, and nothing about the socket: rename, delete and model-save each end in a
  // re-read (`refreshPanel`), and a person tidying their list makes several inside a second. While a read
  // is outstanding the rest are REMEMBERED, not issued -- and a caller is never handed the list from
  // before its own request, because every caller waits on the read that covers it.
  const { document, byId, make } = fakeDom();
  byId.set("wslist", make("div"));
  const asked: string[] = [];
  let release: ((res: unknown) => void) | null = null;
  const answer = (rows: unknown[]) => ({ status: 200, json: () => Promise.resolve(rows) });
  const fetcher = (path: string) => {
    asked.push(path);
    // THE FIRST READ IS HELD OPEN ON PURPOSE: the state this guard is about cannot be reached with a fetch
    // that answers in the same tick, and a test that never gets there measures nothing.
    if (asked.length === 1) return new Promise<unknown>((r) => (release = r));
    return Promise.resolve(answer(ROWS));
  };
  const location = { href: "" };
  const run = new Function(
    "document",
    "innerWidth",
    "fetch",
    "location",
    "confirm",
    PANEL_JS + "; return { refreshPanel };",
  );
  const { refreshPanel } = run(document, 1280, fetcher, location, () => true) as {
    refreshPanel: (currentId: string | null) => Promise<void>;
  };
  // ONE READ OUTSTANDING...
  const first = refreshPanel(null);
  // ...AND TWO ASKED FOR WHILE IT IS: neither issues a request.
  const second = refreshPanel(null);
  const third = refreshPanel(null);
  assertEquals(
    asked.length,
    1,
    "two requests during a read in flight issue no request of their own",
  );
  release!(answer(ROWS));
  await Promise.all([first, second, third]);
  // EXACTLY ONE MORE, not one per request: the memory is a flag, not a queue. MUTANT, confirmed to fail:
  // drop the guard's `panelReadWanted` and this is 3.
  assertEquals(asked.length, 2, "and exactly one read lands after it, however many asked");
  // AND THE DRAW IS THE ONE THE CALLERS WAITED FOR: the rows the trailing read answered, on screen before
  // `await` returned. MUTANT, confirmed to fail: resolve the batch before the draw and this is empty.
  assertEquals(
    byId.get("wslist")!.children.length,
    ROWS.length,
    "the trailing read drew before its callers were let go",
  );
  // AND THE GUARD CLEARS: a read asked for after everything has landed is a read of its own.
  await refreshPanel(null);
  assertEquals(asked.length, 3, "the guard is a guard, not a latch");
});

Deno.test("panel: a frame's one row rebuilds ONE row, and a full read rebuilds them all", () => {
  // THE DOM HALF OF THE COST (2026-10-22, card t20261022-t20261023-031657-add6). Carrying the row in the frame
  // saves the read; if applying it also rebuilt twenty rows, the bytes would be spent again in DOM work. So the
  // property asserted here is node IDENTITY: the rows a frame did not mention are the same nodes afterwards,
  // and a full read replaces all of them. Measured in a browser at 390x844 with 20 rows, `test/browser-test/
  // panel_patch_cost.ts` reports 220 nodes constructed for a rebuild against 11 for a patch.
  const { document, byId, make } = fakeDom();
  byId.set("wslist", make("div"));
  const run = new Function(
    "document",
    "innerWidth",
    "location",
    PANEL_JS + "; return { drawPanel, panelApplyFrame };",
  );
  const { drawPanel, panelApplyFrame } = run(document, 390, AT) as {
    drawPanel: (rows: unknown[], current: string | null) => void;
    panelApplyFrame: (rows: unknown[], gone: string[]) => void;
  };
  // TWENTY ROWS, half running and half closed, so there is a divider in the list as well.
  const rows = Array.from({ length: 20 }, (_, i) => ({
    ...ROWS[0],
    id: "s" + i,
    title: "session " + i,
    open: i < 10,
    running: i < 10,
    state: i < 10 ? "idle" : "closed",
    rev: 100 + i,
  }));
  drawPanel(rows, null);
  const list = byId.get("wslist")!;
  const before = list.children.slice();
  assertEquals(before.length, 21, "twenty rows and the divider between the two groups");

  // ONE ROW MOVES ITS STATUS — the common case: still running, so it keeps its place.
  panelApplyFrame([{ ...rows[3], state: "thinking", rev: 200 }], []);
  const after = list.children.slice();
  assertEquals(after.length, 21, "the same list, with one row drawn again");
  for (let i = 0; i < before.length; i++) {
    if (i === 3) continue;
    assert(before[i] === after[i], "row " + i + " is the SAME NODE: nothing was rebuilt for it");
  }
  assert(before[3] !== after[3], "and the row that moved is a new node");
  // THE WORD IS THE MACHINE'S, DRAWN AS IT IS: `thinking` here, not the `busy` this row used to say - a row that
  // cannot tell a model call from a command is the folding this change deletes.
  assertStringIncludes(
    after[3].text(),
    "thinking",
    "built by the same panelRow, carrying the frame's status",
  );

  // A ROW IS GONE: its node leaves and the others stay the same nodes.
  panelApplyFrame([], ["s5"]);
  const fewer = list.children.slice();
  assertEquals(fewer.length, 20, "the list is one row shorter");
  for (let i = 0; i < 5; i++) {
    assert(fewer[i] === after[i], "row " + i + " survived the removal untouched");
  }
  assert(
    fewer.every((n) => n.getAttribute("data-id") !== "s5"),
    "and the deleted row is not on screen",
  );

  // AND A FULL READ IS STILL A FULL REBUILD: every node is new, which is what the frame path is measured
  // against. MUTANT, confirmed to fail: `panelApplyFrame` calling `drawPanel` instead of reconciling changes
  // nothing, and every `===` above becomes false.
  const held = fewer.length;
  drawPanel(rows.filter((r) => r.id !== "s5"), null);
  const rebuilt = list.children.slice();
  assertEquals(rebuilt.length, held, "the same rows");
  // THE DIVIDER IS NOT A ROW AND IS REUSED even by a full read: it is one node, it is not in the data, and
  // rebuilding it would be a second way of saying the same thing. Every ROW is new.
  const was = new Map(
    fewer.filter((n) => n.getAttribute("data-id")).map((n) => [n.getAttribute("data-id"), n]),
  );
  for (const node of rebuilt) {
    const id = node.getAttribute("data-id");
    if (!id) continue;
    assert(was.get(id) !== node, "a full read builds every row again: " + id);
  }
});
// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.

/**
 * THE READER A STATUS CHANGE IS FOR, WITHOUT A CONTENT FRAME IN SIGHT (card t20261104-060017-0253).
 *
 * This is the test the card asks for by name: the machine no longer puts a status word in a row, so a change of
 * state reaches the list through ONE frame — `{"peer":"state",session,state,since}` — and a page that forgot to
 * read it would draw a dot that never moves. Nothing here sends a row: the frame is the whole of the input.
 *
 * MUTANTS, each confirmed to fail: `panelApplyState` not merging into the map (the dot stays `idle`); the map read
 * only when a row arrives (same); the age drawn from `Date.now()` at read time rather than from `since` (the "3m"
 * assertion goes); and `!open` dropped from `panelStatus` (a closed row wears the live state).
 */
Deno.test("panel: one state frame moves the dot and the word, with no row in it", () => {
  const { document, byId, make } = fakeDom();
  byId.set("wslist", make("div"));
  const run = new Function(
    "document",
    "innerWidth",
    "location",
    PANEL_JS + "; return { drawPanel, panelApplyState, panelStateOf };",
  );
  const { drawPanel, panelApplyState, panelStateOf } = run(document, 1280, AT);
  const row = { ...ROWS[0], id: "s1", open: true, running: true, state: "idle" };
  drawPanel([row], "s1");
  const list = byId.get("wslist")!;
  // row → link → top → name → the dot (`panelRow`), the same path the row test above reads.
  // row -> the status COLUMN -> the dot (2026-12-01: the state has a slot of its own, outside the link).
  const dot = () => list.children[0].children[0].children[0].children[0].children[0].className;
  const text = () => list.children[0].text();
  assertEquals(dot(), "dot idle", "the snapshot's word, drawn");
  assertEquals(
    panelStateOf("s1"),
    { state: "idle", since: 0 },
    "a row's snapshot carries no instant",
  );

  // THE FRAME, AND NOTHING ELSE: three minutes parked, so the age is drawn from `since` and not from a redraw.
  panelApplyState({ peer: "state", session: "s1", state: "parked", since: Date.now() - 180_000 });
  assertEquals(dot(), "dot stalled", "the amber a failed turn already wore");
  assertStringIncludes(text(), "parked", "and the word, not only the colour");
  assert(
    !text().includes("waiting for"),
    "the state word and no age: how long it has been parked is not a thing a person acts on",
  );
  assertEquals(panelStateOf("s1")?.since > 0, true, "and the map kept the instant");

  // AN OLDER ACCOUNT OF THE SAME STATE LOSES: a frame is sent once per transition but two paths deliver it, so a
  // duplicate must draw once and a reordered one must draw nothing.
  panelApplyState({ peer: "state", session: "s1", state: "parked", since: Date.now() - 600_000 });
  assertEquals(dot(), "dot stalled", "an older account of the same state draws nothing");
  assertEquals(
    panelStateOf("s1")?.since,
    Date.now() - 600_000 < Date.now() ? panelStateOf("s1")!.since : 0,
  );
  assertStringIncludes(text(), "parked", "and the newer one's instant is still the one on screen");
  // AND A DIFFERENT STATE IS A DIFFERENT FACT, whose `since` may be older than the state it replaces: `parked since
  // four minutes ago` reported after `idle since one second ago` is a transition, not a stale frame.
  panelApplyState({ peer: "state", session: "s1", state: "idle", since: Date.now() - 900_000 });
  assertEquals(dot(), "dot idle", "a transition is applied whatever its instant");

  // **A SNAPSHOT SENT LATER WINS, AND THAT IS THE RULE RATHER THAN A TIE-BREAK**: rows and frames arrive on one socket
  // in order, so a row the machine sent after a transition carries what the transition produced (`panelLearnState`). A
  // row that AGREES with the map does not take the instant away from it, which is what keeps the age on screen.
  drawPanel([{ ...row, state: "idle" }], "s1");
  assertEquals(panelStateOf("s1")?.since > 0, true, "an agreeing row keeps the frame's instant");
  drawPanel([{ ...row, turns: 3, state: "parked" }], "s1");
  assertEquals(dot(), "dot stalled", "a later snapshot is the machine's current account");
  assertEquals(panelStateOf("s1")?.since, 0, "and a row carries no instant of its own");

  // A CLOSED ROW SAYS `closed`, AS THE MACHINE'S OWN STATE WORD: `open` is a fact about the row, and the word it draws
  // is the state (`loombot/registry.ts` `summary` sends `state: "closed"` for a session nobody started).
  drawPanel([{ ...row, open: false, running: false, state: "closed" }], "s1");
  assertEquals(dot(), "dot closed");
  assertStringIncludes(text(), "closed");
});

Deno.test("panel: a panel OPENED AFTER the transition reads the state off the row", () => {
  // THE HOLE THE SPLIT CLOSES (2026-11-04, the owner's decision on card t20261104-060017-0253). The control frame is
  // INCREMENTAL: it says a transition once, to the panels that are open. A page opened afterwards has missed every one
  // of them, and the version before this test drew `idle` for a session whose last turn had failed - the state was on a
  // wire that had already gone by. What fixes it is the FULL binary frame: the snapshot a socket takes as it opens
  // carries each row's `state`, and this is the test that says so, on a page whose socket has never seen a frame.
  //
  // MUTANT, and this is the one that matters: take `state` out of `registry.summary()` (or out of the row the panel
  // draws) and every assertion here fails while every other test in this file still passes.
  const { document, byId, make } = fakeDom();
  byId.set("wslist", make("div"));
  const run = new Function(
    "document",
    "innerWidth",
    "location",
    PANEL_JS + "; return { drawPanel, panelStateOf };",
  );
  const { drawPanel, panelStateOf } = run(document, 1280, AT);
  const list = byId.get("wslist")!;
  // row -> the status COLUMN -> the dot (2026-12-01: the state has a slot of its own, outside the link).
  const dot = () => list.children[0].children[0].children[0].children[0].children[0].className;
  const text = () => list.children[0].text();
  // FIRST PAINT, NO FRAME AT ALL: the rows are the whole of what this page knows.
  drawPanel([
    { ...ROWS[0], id: "s1", open: true, running: false, state: "parked" },
    { ...ROWS[0], id: "s2", title: "the second", state: "thinking" },
    { ...ROWS[0], id: "s3", title: "the third", state: "idle" },
    { ...ROWS[0], id: "s4", title: "the fourth", open: false, state: "closed" },
  ], "s1");
  assertEquals(panelStateOf("s1")?.state, "parked", "a failed turn is parked on first paint");
  assertEquals(panelStateOf("s2")?.state, "thinking");
  assertEquals(panelStateOf("s3")?.state, "idle");
  assertEquals(panelStateOf("s4")?.state, "closed");
  // AND THE ROW DRAWS IT: the word, not only the class - a dot with no word is an unreadable panel.
  assertEquals(dot(), "dot stalled");
  assertStringIncludes(text(), "parked");
  // AND THE WORD ALONE, WITH NO DURATION (the owner, 2026-11-28: "no duration on parked - the word alone"). A row
  // knows the word and not the instant; the two shapes that produced this ruling are `waiting for 0m` on a page that
  // has just opened and `waiting for 498327h` measured from 1970, and neither may come back.
  assert(!text().includes("waiting for"), text());
  assert(!text().includes("waits for input"), text());
  assertStringIncludes(text(), "parked");
});
/**
 * HOW LONG A PARKED STATE HAS HELD, in the unit a person reads - and NOTHING AT ALL when the record cannot
 * say when it began (card t20261106-151226-dd52).
 *
 * THE THREE RECORDS, which are the three ways an instant reaches this chrome:
 *   PRESENT  a frame's `since` - the machine said when the state began, and the age is real;
 *   ZERO     what `panelLearnState` writes when a row carries none (`since: 0`), and what a frame that has
 *            no instant could say;
 *   ABSENT   the field is not in the record at all - a snapshot row (the machine sends the instant once, in
 *            a frame) and, after a loombot restart, the state tracker's baseline, which sends no frame.
 *
 * 498327 hours is 20763 days, and 20763 days before 2026-11-06 is December 1969: ZERO and ABSENT were both
 * measured from the epoch and printed as a duration. The owner saw it on an old session he had just opened.
 *
 * MUTANTS, each confirmed to fail: the `instantAt` guard dropped from `panelParked` (ABSENT and ZERO read
 * "parked · waiting for 498327h" again); the month branch dropped (a session from last month reads
 * "waiting for 1080 hours"); `counted` dropped for `n + " " + unit + "s"` ("1 minutes").
 */
Deno.test("panel: a parked session with no recorded instant says parked, and none of them says 1970", () => {
  const { document, byId, make } = fakeDom();
  byId.set("wslist", make("div"));
  const run = new Function(
    "document",
    "innerWidth",
    "location",
    PANEL_JS + "; return { drawPanel, panelApplyState, panelStateOf, panelParked };",
  );
  const { drawPanel, panelApplyState, panelStateOf, panelParked } = run(document, 1280, AT);
  const list = byId.get("wslist")!;
  const text = () => list.children[0].text();
  const now = Date.now();

  // ② ZERO AND ③ ABSENT ARE ONE THING TO A READER: there is no instant, so there is no duration. `since: 0`
  // is the sentinel the map holds for a row, so it is asserted as the map holds it rather than guessed at.
  assertEquals(panelParked(0), "parked", "0 is an absence, not December 1969");
  assertEquals(panelParked(null), "parked", "and so is a null");
  assertEquals(panelParked(undefined), "parked", "and a field that is not there at all");
  assertEquals(panelParked(NaN), "parked", "and arithmetic that produced nothing");

  // ③ ABSENT, THROUGH THE ROW, which is how the owner met it: the list draws `parked`, and so does the
  // status row this same map feeds.
  drawPanel([{ ...ROWS[0], id: "s1", open: true, running: false, state: "parked" }], "s1");
  assertEquals(
    panelStateOf("s1"),
    { state: "parked", since: 0 },
    "a row carries no instant of its own",
  );
  assertStringIncludes(text(), "parked");
  assert(!text().includes("waiting for"), "no duration from a record with no time: " + text());
  assertEquals(
    panelParked(panelStateOf("s1")!.since),
    "parked",
    "and the parked word is the state alone",
  );

  // ② ZERO, THROUGH A FRAME: a machine that states a state and cannot say when teaches nothing, and takes
  // nothing away either.
  panelApplyState({ peer: "state", session: "s1", state: "parked", since: 0 });
  assertEquals(panelStateOf("s1")!.since, 0, "a frame with no instant is not an account of one");
  assert(!text().includes("waiting for"), text());

  // ① PRESENT: the owner's ruling (2026-11-06) - the state word and NOTHING about how long, because a
  // duration a person cannot act on is the number that produced "498327h" when an instant was missing.
  panelApplyState({ peer: "state", session: "s1", state: "parked", since: now - 4 * 60_000 });
  assertEquals(panelParked(now - 4 * 60_000), "parked");
  assertEquals(panelParked(now - 45 * 86_400_000), "parked");
  assert(!text().includes("waiting for"), text());
});

/**
 * A ROW'S LAST ACTIVITY, which is the other duration this chrome prints: the same two faults, and the same
 * ladder now. `at` is 0 on the machine's side when it has no mtime for a conversation (registry.list), and
 * a session nobody has spoken to must not read as 20763 days old.
 */
Deno.test("panel: last activity says nothing rather than 1970, and a date past a month", () => {
  const { document, byId, make } = fakeDom();
  byId.set("wslist", make("div"));
  const run = new Function(
    "document",
    "innerWidth",
    "location",
    PANEL_JS + "; return { drawPanel };",
  );
  const { drawPanel } = run(document, 1280, AT);
  const list = byId.get("wslist")!;
  const text = () => list.children[0].text();
  const at = Date.now() - 45 * 86_400_000;
  const d = new Date(at);
  const pad = (n: number) => (n < 10 ? "0" : "") + n;
  const ymd = d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
  // NO mtime: the machine says 0, and the row says it has nothing to say.
  drawPanel([{ ...ROWS[1], id: "s2", state: "idle" }], null);
  assertStringIncludes(text(), "nothing said yet");
  assert(!text().includes("1970"), text());
  assert(!/\d{4,} days? ago/.test(text()), "and no thousand-day age: " + text());
  // A REAL ONE, past a month: the DATE, not "45 days ago".
  drawPanel([{ ...ROWS[0], id: "s2", state: "idle", at }], null);
  assertStringIncludes(text(), ymd);
  assert(!text().includes("days ago"), "a month-old row is a date: " + text());
  // AND UNDER A MONTH IT IS STILL THE AGE, in days.
  drawPanel([{ ...ROWS[0], id: "s2", state: "idle", at: Date.now() - 3 * 86_400_000 }], null);
  assertStringIncludes(text(), "3 days ago");
});
/**
 * **NOTHING THAT CAN TAKE THE FOCUS SITS INSIDE AN `aria-hidden` SUBTREE** -- the owner's console, 2026-11-06:
 *
 *   Blocked aria-hidden on an element because its descendant retained focus.
 *   Element with focus: <a.fill>
 *   Ancestor with aria-hidden: <a class="fill current" href="/session/20261006T170807" tabindex="-1" aria-hidden="true">
 *
 * The element is the row's `.fill` (panelRow above): the strip's empty left side, drawn as an anchor with the
 * row's href so that a press anywhere in the row opens the row, `tabindex="-1"` so it is not a second tab stop,
 * and `aria-hidden` so a screen reader hears one link per row instead of two. FOCUS MOVES ON MOUSEDOWN and a
 * link with an href is focusable by click whatever its tabindex, so that press put the keyboard focus inside a
 * subtree the page had told assistive technology to ignore: the link was announced as nothing and the focus was
 * drawn nowhere. Chrome refuses the hide; a screen-reader user simply loses their place (and their link).
 *
 * THE PROPERTY, asserted on the list the real script draws, in the states a row can be in (one row current,
 * one parked, one closed): every element carrying `aria-hidden="true"` --
 *   - has NO DESCENDANT a Tab can land on (`a[href]`, `button`, `input`, `select`, `textarea`, `[tabindex]`),
 *     which is the rule the browser test re-checks against the served bytes; and
 *   - if it could ITSELF take the focus (an anchor with an href), it REFUSES it -- a mousedown that cancels,
 *     and an onfocus that hands the focus to the row's real link. `inert` would do both, and cannot be used
 *     here: an inert subtree is absent to hit testing, so the strip would stop opening the row (measured:
 *     test/browser-test/panel_fill_focus.ts step 4).
 *
 * WOULD BREAK: the `keepFocus(fill)` line, the `fill.onfocus` handoff, a focusable element added inside a
 * hidden subtree, or a second hidden duplicate drawn anywhere in the list.
 */
Deno.test("panel: no aria-hidden subtree in the drawn list can take the focus", () => {
  const { document, byId, make } = fakeDom();
  byId.set("wslist", make("div"));
  // #panel, WITH THE LIST INSIDE IT, because `closesDrawer`'s handler is on the panel and walks UP from what
  // was pressed: a fake that made them siblings would never reach the root and the walk would prove nothing.
  const panel = make("div");
  const list = byId.get("wslist")!;
  panel.appendChild(list);
  byId.set("panel", panel);
  const run = new Function(
    "document",
    "innerWidth",
    "location",
    PANEL_JS + "; return { drawPanel };",
  );
  const { drawPanel } = run(document, 1280, AT);
  // ONE ROW IS 'here' and one is parked, so the drawing path that marks a row and the one that reports a
  // stalled agent are both in the DOM this test walks.
  drawPanel(ROWS, "api");
  const all = <T extends { children: T[] }>(e: T): T[] => [e, ...e.children.flatMap(all)];
  const FOCUSABLE_TAGS = ["button", "input", "select", "textarea"];
  type El = ReturnType<typeof make>;
  const focusable = (n: El): boolean =>
    n.tag === "a"
      ? n.getAttribute("href") !== null
      : FOCUSABLE_TAGS.includes(n.tag) || n.getAttribute("tabindex") !== null;
  const hidden = all(list).filter((n) => n.getAttribute("aria-hidden") === "true");
  assertEquals(
    hidden.length,
    ROWS.length,
    "every drawn row carries its strip's duplicate, so this is not vacuous",
  );
  const findings: string[] = [];
  for (const n of hidden) {
    for (const d of all(n).slice(1)) {
      if (focusable(d)) {
        findings.push(n.tag + "." + n.className + " > " + d.tag + "." + d.className);
      }
    }
    // THE ELEMENT ITSELF: an aria-hidden anchor with an href is focusable, so it has to be wired to refuse.
    if (focusable(n)) {
      assertEquals(
        typeof n.onmousedown,
        "function",
        "a hidden duplicate cancels mousedown, so it cannot focus",
      );
      assertEquals(
        typeof n.onfocus,
        "function",
        "and any focus that arrives anyway is handed elsewhere",
      );
    }
  }
  assertEquals(findings, [], "no aria-hidden subtree holds anything a Tab can land on");
});

/**
 * **AND THE PRESS THAT NAMED IT DOES NOT MARK IT EITHER.** The console's element was `a.fill current`: the
 * `.current` came from `closesDrawer`, which marks the link a reader just pressed -- and `.current` is also
 * what the SAME handler reads as "this is the page you are on", so the mark on the hidden duplicate made the
 * second press on the strip do nothing at all (and a mark left on the row behind swallowed that row's press).
 *
 * The pair below is the whole claim: a press on the duplicate marks NOTHING (and still shuts the drawer, so the
 * walk ran), and a press on the row's real link still takes the mark -- so this is a guard, not a dead branch.
 */
Deno.test("panel: a press on the strip does not put the page's own mark on the hidden duplicate", () => {
  const { document, byId, make } = fakeDom();
  byId.set("wslist", make("div"));
  const panel = make("div");
  const list = byId.get("wslist")!;
  panel.appendChild(list);
  byId.set("panel", panel);
  const run = new Function(
    "document",
    "innerWidth",
    "location",
    PANEL_JS + "; return { drawPanel };",
  );
  const { drawPanel } = run(document, 1280, AT);
  drawPanel(ROWS, "api");
  const row = list.children[0];
  // THE LINK IS THE `.ws` SLOT AND THE FILL IS UNDER THE STRIP (2026-12-01): the status column may come first, and
  // the panel's presses are one wrapper inside the strip.
  const link = row.children.find((c) => c.className === "ws")!;
  const strip = row.children.find((c) => c.className.split(" ")[0] === "rowacts")!;
  const fill = under(strip).find((c) => c.className === "fill")!;
  assert(fill && link, "the row has its link and its duplicate");
  const press = (target: unknown) => {
    // The handler is the page's own: nothing here re-implements the walk.
    panel.onclick!({ target });
  };
  press(fill);
  assertEquals(fill.className, "fill", "the hidden duplicate takes no mark");
  assertEquals(document.body.dataset.drawer, "closed", "and the press was still handled");
  // THE MARK IS STILL ONE, AND IT IS THE PAGE YOU PRESSED: a press on the row's own link takes it.
  press(link);
  assert(
    link.className.split(" ").includes("current"),
    "the row's real link is the one that gets marked",
  );
  // AND IT NEVER PICKS ONE UP FROM ANYWHERE ELSE EITHER: the mark is what makes the NEXT press on the same
  // link answer "this is the page you are on" with nothing at all, so a duplicate that cannot carry it is a
  // duplicate whose every press is a press. (The mark on a ROW's link is never taken off -- the loop above
  // only walks `#panel .open.current`, the sidebar's doors -- which is exactly why a hidden duplicate must
  // not be able to acquire one.)
  press(fill);
  press(fill);
  assertEquals(
    fill.className,
    "fill",
    "two more presses on the strip, and it still carries no mark",
  );
  assertEquals(document.body.dataset.drawer, "closed", "and every one of them was handled");
});

/**
 * **THE PICKER OFFERS THE SESSIONS THAT ARE OPEN, OR THE RECENT ONES** (card t20261123-213253-de24).
 *
 * The owner's design, and it is TWO cases rather than three: something is up → one heading and those rows;
 * nothing up → one heading and the four most recently used. There is no 'continue' row singled out, because
 * any of these can be continued.
 *
 * THE ROWS ARE THE PANEL'S OWN -- the same classes, dot, name and status word, and the same link -- so there
 * is one row language on the page and not two. What the welcome changes is what each line SAYS: the first is
 * the name (or the last thing said, when there is no name: an empty line with a caption under it reads as a
 * bug rather than as a session nobody has named), and the second is 'what was last said · how long ago',
 * where the sidebar says the turn count.
 *
 * THE ORDER IS THE SERVER'S, and that is the other half of this card: `list()` sorts by LAST USE
 * (`registry.ts` `lastUsed`) and the page keeps what it is given. A second sort here would be a second
 * answer to "which of these did I use last".
 */
Deno.test("panel: the picker offers the sessions that are open, or the four most recent", () => {
  const { document, byId, make } = fakeDom();
  byId.set("wslist", make("div"));
  byId.set("welcomelist", make("div"));
  const run = new Function(
    "document",
    "innerWidth",
    "location",
    PANEL_JS + "; return { drawPanel };",
  );
  // A PICKER: the PATH names no session, which is what `HERE` is read from (`pagePath`/`sessionInPath`) --
  // the machine's own `/`, and "new" again at the edge's /client/.
  const { drawPanel } = run(document, 1280, { href: "/", pathname: "/", search: "", hash: "" });
  const box = byId.get("welcomelist")!;
  // THE TWO SENTENCES ABOVE THE LIST (the owner's copy, 2026-11-24): where settings are, which the document
  // says and nothing rewrites, and what to do, which is the one line that moves with the state.
  byId.set("welcomewhat", make("p"));
  byId.set("welcomewhere", make("p"));
  byId.set("welcomerecent", make("section"));
  const what = byId.get("welcomewhat")!;
  const where = byId.get("welcomewhere")!;
  const recent = byId.get("welcomerecent")!;
  const minutes = (n: number) => Date.now() - n * 60_000;
  const row = (id: string, more: Record<string, unknown> = {}) => ({
    id,
    path: "/Users/x",
    title: "fix the parser",
    last: "and now the lexer",
    created: minutes(60 * 24 * 3),
    at: minutes(30),
    turns: 9,
    open: false,
    running: false,
    state: "closed",
    ...more,
  });
  /** The sessions drawn, in order -- the heading is a `.whead`, and it is not one of them. */
  const ids = () => box.children.slice(1).map((n) => n.children[0].href.split("/").pop());

  // ① NOTHING IS OPEN: ONE heading over the THREE most recently used — closed sessions alone, because three
  // is the floor (WELCOME_MIN) and a list of one is not a list.
  drawPanel([
    row("c1", { at: minutes(4), last: "the last words" }),
    row("c2"),
    row("c3"),
    row("c4"),
    row("c5"),
  ], null);
  assertEquals(box.children.length, 4, "a heading and three rows, and not the fourth and fifth");
  // A HEADING OVER THE ROWS, and WHAT IT SAYS IS NOT PINNED (the owner, 2026-11-24): it is copy. What IS
  // pinned is that there is exactly ONE heading and it is the same one in every state — two headings that
  // described states was the thing to remove.
  assertEquals(box.children[0].className, "whead", "a heading, over the rows");
  assert(
    box.children[0].textContent.length > 0,
    "and it says something: " + box.children[0].textContent,
  );
  const headOne = box.children[0].textContent;
  assertEquals(ids(), ["c1", "c2", "c3"], "the server's order, kept — and cut at the floor");
  // THE SECOND LINE IS 'what was last said · how long ago'. The sidebar's turn count is noise on a list you
  // are choosing from.
  const aboutOf = (n: number) => box.children[n].children[0].children[1].textContent;
  assertEquals(aboutOf(1), "the last words · 4 minutes ago", "what it was doing, and when");
  assert(
    !box.text().includes("turns"),
    "and nothing about how much conversation there is: " + box.text(),
  );
  // **THE SCRIPT WRITES ONE SLOT AND NOT THE OTHER.** The second paragraph — what to do — is its sentence,
  // and the first one — where everything else is — is the DOCUMENT'S, in either state.
  //
  // WHAT EACH SENTENCE SAYS IS NOT PINNED (the owner, 2026-11-24): the copy changed three times in one day,
  // and an assertion holding the words fights the next change rather than protecting anything. What is
  // asserted is the BEHAVIOUR — something is written, the other slot is left alone, and the two states do not
  // read the same.
  assert(what.textContent.length > 0, "the state's own sentence is written: " + what.textContent);
  const withRows = what.textContent;
  assertEquals(where.textContent, "", "the settings sentence is not the script's to write");
  // THE LIST IS ITS OWN CARD, and it is on screen exactly while it has a row in it.
  assertEquals(recent.hidden, false, "with sessions, the list's card is there");

  // ② AN OPEN SESSION COMES FIRST, and a closed one is added under it only because one session is under the
  // floor of three.
  const up = { running: true, open: true, state: "idle" };
  drawPanel([row("r1", { ...up, at: minutes(2) }), row("c1")], null);
  assertEquals(box.children[0].className, "whead", "one heading, like the other case");
  assertEquals(
    box.children[0].textContent,
    headOne,
    "and it is the SAME heading: one, not one per state",
  );
  assertEquals(
    ids(),
    ["r1", "c1"],
    "the session that is up first, then a closed one to make three",
  );
  // A session whose root has ENDED is still `open` and is not running (`registry.ts`): it is not one of the
  // sessions that are UP, so it is drawn after them — as a closed row, which is what the row says it is.
  drawPanel([row("r1", up), row("dead", { open: true, state: "idle" })], null);
  assertEquals(ids(), ["r1", "dead"], "up first, then the rest, in the server's own order");
  // ③ THE CEILING: five rows however many are up, and it is the five most recently used (the server's order),
  // because the composer must not be pushed down by a shortcut.
  const six = ["r1", "r2", "r3", "r4", "r5", "r6"].map((id) => row(id, up));
  drawPanel(six, null);
  assertEquals(ids(), ["r1", "r2", "r3", "r4", "r5"], "five, and not the sixth");

  // ④ A ROW WITH NO NAME PUTS THE LAST THING SAID ON ITS FIRST LINE, and does not then repeat it.
  drawPanel([row("c1", { title: "", last: "what I said last", at: minutes(120) })], null);
  const nameless = box.children[1];
  assertStringIncludes(
    nameless.children[0].children[0].children[0].text(),
    "what I said last",
    "the first line, where an empty name would have been",
  );
  assertEquals(aboutOf(1), "2 hours ago", "and the second line is only how long ago");

  // ⑤ IT IS THE PANEL'S ROW, NOT A SECOND ONE: same classes, same link, and no row actions.
  assertEquals(nameless.className, "wsrow", "the sidebar's row, class for class");
  assertEquals(
    nameless.children.length,
    1,
    "a link and nothing else: no ⋯ menu on a list you choose from",
  );
  assertEquals(nameless.children[0].href, "/session/c1", "and choosing it opens it");

  // ⑥ A MACHINE NOBODY HAS USED YET: no heading over nothing -- the greeting is the page -- and the line
  // above the composer says something else, because there is nothing below to continue.
  drawPanel([], null);
  assertEquals(box.children.length, 0, "nothing to offer, and nothing said about it");
  assert(what.textContent.length > 0, "and a sentence is written either way: " + what.textContent);
  assertNotEquals(what.textContent, withRows, "the two states do not read the same");
  assertEquals(
    recent.hidden,
    true,
    "and with nothing to offer there is NO second card, not an empty one",
  );
  assertEquals(where.textContent, "", "and the settings sentence is still not the script's");
});

/**
 * **THE MARK ON "new session…" FOLLOWS THE PAGE, INCLUDING WHEN THE PAGE DOES NOT RELOAD** (the owner's phone,
 * 2026-11-24): open the picker, press a session in the welcome list, land in it — and the door to the picker
 * was STILL drawn as the page you are on, beside the session actually on screen.
 *
 * WHY IT COULD HAPPEN: the mark is put on by the press that leaves (closesDrawer's loop) and taken off by the
 * document that ARRIVES. An in-page switch arrives nowhere, so nothing took it back. `panelCurrent` is the one
 * function that moves the current mark without redrawing the list, and it is given the id — so it sets the
 * door from it.
 */
Deno.test("panel: the picker's door is marked only while the picker is the page", () => {
  const { document, byId, make } = fakeDom();
  byId.set("wslist", make("div"));
  const door = make("a");
  // THE STATE THE BUG STARTS IN: a press on the door marked it, and no document has arrived since.
  door.className = "open current";
  byId.set("newsession", door);
  const run = new Function(
    "document",
    "innerWidth",
    "location",
    PANEL_JS + "; return { drawPanel, panelCurrent };",
  );
  const p = run(document, 1280, AT);
  const up = { running: true, open: true, state: "idle" };
  p.drawPanel([{ ...ROWS[0], ...up, id: "s1" }], "new");
  assertEquals(
    door.className.includes("current"),
    true,
    "on the picker, the door IS the page you are on",
  );
  // THE SWITCH ITSELF: same document, new current id.
  p.panelCurrent("s1");
  assertEquals(
    door.className.includes("current"),
    false,
    "and entering a session takes the mark off it",
  );
  assertEquals(
    byId.get("wslist")!.children[0].className.includes("here"),
    true,
    "while the session now on screen gains the sidebar's own mark",
  );
  // AND BACK: the picker is the page again.
  p.panelCurrent("new");
  assertEquals(
    door.className.includes("current"),
    true,
    "back on the picker, the door wears it again",
  );
  assertEquals(
    byId.get("wslist")!.children[0].className.includes("here"),
    false,
    "and no session claims to be the page you are on",
  );
});

/**
 * **THE TWO THINGS THAT MADE A PRESS ON A WELCOME ROW DO NOTHING AT ALL** (both measured in real Chrome at
 * 390x844, 2026-11-24, against a loombot of its own — a fake DOM can click nothing, which is why neither of
 * these was caught by a unit test).
 *
 * 1. THE HANDLER HOOKED ONE LIST INSTEAD OF THE ROW. `conversation.js`'s press handler took a press in-page
 *    only for `#wslist a` — the SIDEBAR's rows — so a press on the picker's welcome row fell through to the
 *    browser, which followed the href: on the relay that is an edge 404, because the edge serves `/` and
 *    nothing else. It now hooks `.ws`, the class `panelRow` puts on the link it builds, so a row is a row
 *    wherever it is drawn and a third surface needs no third selector.
 * 2. AN EMPTY TRANSCRIPT ATE THE PRESS. `#welcome` and `#log` share grid-row 2 / grid-column 1, and `#log`
 *    comes later in the document — so on the picker the log, an empty box the size of the card, painted over
 *    the greeting. `elementFromPoint` at the middle of a row answered the log; the press did nothing, and
 *    the page looked dead rather than wrong. `#log:empty` declines the presses it cannot use.
 *
 * AND THE SEQUEL IS WORTH THE LINE: `#welcome { z-index:1 }` fixed (2) and BROKE the phone's drawer — a card
 * with a z-index painted over the `position:fixed` panel, and a sidebar row's centre read back as `whead`.
 * So the fix that shipped cannot reorder anything, and this test is what says so.
 */
Deno.test("panel: a press is hooked to the ROW, and an empty transcript is not in the way", () => {
  // COMMENTS STRIPPED FIRST, so a rule cannot be found in the prose that explains it — the sentence above
  // quotes the z-index fix it forbids, and a regex over the raw sheet found it there.
  const rules = SHELL_CSS.replace(/\/\*[\s\S]*?\*\//g, "");
  // **AND IT ASKS FOR THE ANCHOR, NOT THE CLASS** (2026-12-01): a row with no address is drawn as a BUTTON
  // (`client/row.js`), and its press belongs to whoever put it there - the model list sets the default model. A
  // handler that took every `.ws` answered that press with "that session has no address".
  assert(
    SESSION_JS.includes('.closest("a.ws, a.open")'),
    "the press handler hooks the row's own LINK, so the picker's rows are the same path as the sidebar's",
  );
  assert(
    !SESSION_JS.includes('closest("#wslist a'),
    "and not one list: that is what left the welcome's rows to the browser",
  );
  assert(
    /#log:empty\s*\{[^}]*pointer-events\s*:\s*none/.test(rules),
    "an empty transcript takes no presses: " +
      SHELL_CSS.slice(SHELL_CSS.indexOf("#log:empty"), SHELL_CSS.indexOf("#log:empty") + 40),
  );
  assert(
    !/#welcome\s*\{[^}]*z-index/.test(rules),
    "and the card carries NO z-index — that fixed the press and covered the phone's drawer",
  );
});

/**
 * **THE GREY DOOR IS NOT A STACKING CONTEXT, AND THE ROW'S MENU HANGS WHERE THERE IS ROOM** (the owner's phone,
 * 2026-11-24, found by a real Chrome and not by this file: the last row's `⋯` menu was painted UNDER the
 * `new session…` button — the pill sliced across the menu's first two items — and ONLY while that button was
 * grey, which is what pointed at its rule).
 *
 * THE CAUSE, in one property: `opacity:.55` on `#panel .open.current`. An element with opacity below 1 becomes
 * a stacking context, and one whose z-index is auto is painted with the POSITIONED boxes rather than the in-flow
 * ones — so a static button sitting after the list in #wsbody started painting over the absolute .sheet hanging
 * out of a row. Every other state of the door has opacity 1 and the menu painted above it.
 *
 * SO THE RULE THAT KEEPS THE GREY MUST ALSO KEEP THE BUTTON OUT OF THAT LAYER: no opacity, and no position
 * either — a veil pseudo-element reproduced the colours exactly and still failed, because hanging it needs
 * `position:relative` on the button, which is the same layer one step further along. The grey is three
 * color-mix values instead: 0.55 x the colour + 0.45 x --panel, which is what the compositor was doing anyway.
 *
 * AND THE SECOND HALF, which is a different bug in the same place: a menu whose `top:100%` would pass the panel's
 * bottom now hangs UPWARD (client/panel.js panelPlaceSheet, .sheet.up). Measured with six sessions at 390x844:
 * the sheet was at y 765..904 with `rename` and `delete` below the fold and `elementFromPoint` at their centres
 * answering NOTHING; it now sits at 586..725 with every item reachable.
 */
Deno.test("panel: the grey door does not stack, and a low row's menu hangs upward", () => {
  const rules = PANEL_CSS.replace(/\/\*[\s\S]*?\*\//g, "");
  const current = rules.match(/#panel \.open\.current\s*\{[^}]*\}/);
  assert(current, "the door's current state is still drawn by a rule of its own");
  assert(
    !/opacity\s*:/.test(current![0]),
    "and it carries NO opacity: that is the stacking context that painted the button over the row menu",
  );
  assert(
    !/position\s*:/.test(current![0]),
    "and no position either: positioned is the same layer the opacity put it in, however the grey is drawn",
  );
  assert(
    /color-mix\(in srgb/.test(current![0]),
    "the grey is computed from the theme's colours instead: " + current![0].slice(0, 160),
  );
  assert(
    /\.sheet\.up\s*\{[^}]*bottom\s*:\s*100%/.test(rules),
    "a sheet that does not fit below hangs above the row it belongs to",
  );
  assert(
    PANEL_JS.includes("panelPlaceSheet") && PANEL_JS.includes('classList.add("up")'),
    "and something decides that per menu, after the row has a box to measure",
  );
});

/**
 * **THE SLOT HAS THREE STATES AND THE THIRD ONE IS THE DOCUMENT'S** (the owner, 2026-11-24: while the rows have
 * not arrived it says so, rather than promising a list that is not there yet).
 *
 * WHY THIS IS THE HALF A UNIT TEST CAN HOLD: the loading state lives in the MARKUP (shared/web_page_html.ts),
 * because that is what a person sees first and what a script-less page keeps — and because `drawWelcome` cannot
 * be the one to show it: `panelShow` reads `rows.length` before it draws, so a page with no rows has simply not
 * drawn yet. So what can go wrong is the two halves disagreeing — a markup that keeps the no-sessions sentence,
 * or a script that draws one of them before the rows land — and that is what this asserts, in STATES rather
 * than in words: three strings, all different, and the card shown for one of them.
 *
 * The words themselves are the owner's and are not pinned here (the same rule as the press test above): this
 * test survives any rewording and fails the moment a state goes missing or two of them collapse into one.
 */
Deno.test("panel: the picker's third state is the document's, and the three states differ", () => {
  const shipped = PAGE.slice(PAGE.indexOf('<p id="welcomewhat">'));
  const markup = shipped.slice(shipped.indexOf(">") + 1, shipped.indexOf("</p>"));
  const { document, byId, make } = fakeDom();
  byId.set("wslist", make("div"));
  byId.set("welcomelist", make("div"));
  byId.set("welcomewhat", make("p"));
  byId.set("welcomerecent", make("section"));
  byId.get("welcomerecent")!.hidden = true;
  const run = new Function(
    "document",
    "innerWidth",
    "location",
    PANEL_JS + "; return { drawPanel };",
  );
  const { drawPanel } = run(document, 1280, { href: "/", pathname: "/", search: "", hash: "" });
  const what = byId.get("welcomewhat")!;
  const recent = byId.get("welcomerecent")!;
  const row = {
    id: "s1",
    path: "/Users/x",
    title: "fix the parser",
    last: "and now the lexer",
    created: Date.now() - 3_600_000,
    at: Date.now() - 60_000,
    turns: 9,
    open: false,
    running: false,
    state: "closed",
  };
  drawPanel([row], null);
  const withRows = what.textContent;
  const cardWithRows = recent.hidden;
  drawPanel([], null);
  const without = what.textContent;
  const cardWithout = recent.hidden;
  assert(withRows !== without, "the sentence is a fact about the rows, so it changes when they do");
  assertNotEquals(
    markup,
    withRows,
    "the document does not ship the with-rows sentence: it has no rows",
  );
  assertNotEquals(
    markup,
    without,
    "nor the no-rows one: that would be a claim about a machine it has not asked",
  );
  assertStringIncludes(markup.trim(), "…", "and it is drawn as something still happening");
  assertEquals(cardWithRows, false, "with rows the second card is there");
  assertEquals(cardWithout, true, "and with none it is not");
});

/**
 * AND A SESSION PAGE SAYS NOTHING INTO THAT LIST. The document is one for every page (`tools/client_build.ts`),
 * so `#welcomelist` is in the bytes a conversation is served too, and it is hidden with the greeting it sits
 * in. Drawing it there would spend a link per session on something nobody can see -- and, worse, would be the
 * page saying two different things about one list.
 */
Deno.test("panel: a session page draws nothing into the picker's list", () => {
  const { document, byId, make } = fakeDom();
  byId.set("wslist", make("div"));
  byId.set("welcomelist", make("div"));
  const run = new Function(
    "document",
    "innerWidth",
    "location",
    PANEL_JS + "; return { drawPanel };",
  );
  const { drawPanel } = run(document, 1280, AT);
  drawPanel([{ ...ROWS[0], id: "s2", state: "idle", running: true, open: true }], "s2");
  assertEquals(
    byId.get("welcomelist")!.children.length,
    0,
    "the block is the picker's, and this is a conversation",
  );
  assertEquals(
    byId.get("wslist")!.children.length,
    1,
    "and its own row is still drawn where it belongs",
  );
});

// ---------------------------------------------------------------------------------------------------------
// THE PRESS THAT TURNS REMOTE ACCESS OFF ASKS FIRST (the owner, 2026-11-28: 加上确认).
//
// The row is a plain form POST to `/apis/account/unbind` (`shared/account_line.ts` `press`), and it stays one: a
// page whose script never runs still turns remote access off. THIS IS THE OTHER HALF - what the script does with
// the token that form now carries (`data-press="unbind"`): the submit is stopped, THE PAGE'S ONE CARD goes up
// (`dialogConfirm`, which is `dialogOpen`), and the card's action is what submits the row's own form.
//
// WHAT WOULD BREAK: a press that posts before the card is answered (the whole point of the change), a card built
// as a second markup or asked with `confirm()`, an action that fetches the route itself (a script-less page and a
// scripted one would then send different requests), a cancel that posts, a second press on the action that posts
// twice, and an ENABLE that asks at all - nothing is lost by turning remote access on.
Deno.test("panel: the press that takes remote access away ASKS first, in the page's one card", () => {
  const { document, byId, make, fire } = fakeDom();
  for (const id of ["menu", "panel", "scrim", "wslist", "panelmsg", "appmenu"]) {
    byId.set(id, make("div"));
  }
  // THE CARD'S BODY IS THE PAGE'S OWN (`#dialogfields` / `#dialogloss`, shared/settings_view.ts): the sentence a
  // person reads is served with the document, and the card borrows it - no script writes prose into a page.
  const fields = make("div");
  fields.setAttribute("id", "dialogfields");
  fields.hidden = true;
  const loss = make("p");
  loss.setAttribute("id", "dialogloss");
  loss.hidden = true;
  fields.appendChild(loss);
  byId.set("dialogfields", fields);
  byId.set("dialogloss", loss);

  // WHAT A SUBMIT OF THE ROW'S FORM COMES TO, counted: the card's action does it, and nothing else may.
  const posted: string[] = [];
  /**
   * THE ROW AS THE SERVER DRAWS IT, in the document: `#acctline` the form, `#acctbtn` the press, the act on the
   * form - and `submit` counted, because submitting THAT form is what the card's action is for.
   */
  const row = (act: string) => {
    const form = make("form");
    form.setAttribute("id", "acctline");
    form.dataset.press = act;
    form.setAttribute("action", "/apis/account/" + act);
    const btn = make("button");
    btn.setAttribute("id", "acctbtn");
    btn.dataset.state = "working";
    const label = make("span");
    label.className = "acctlabel";
    label.textContent = "Remote access";
    btn.appendChild(label);
    form.appendChild(btn);
    form.submit = () => void posted.push(String(form.getAttribute("action")));
    byId.set("acctline", form);
    byId.set("acctbtn", btn);
    return form;
  };

  const run = new Function(
    "document",
    "innerWidth",
    "location",
    "localStorage",
    PANEL_JS + "; return {};",
  );
  const store = new Map<string, string>();
  run(document, 390, AT, {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
  });
  const dialog = () => dialogOf(document.body as unknown as ActEl);
  /** A submit of one of those forms, and whether the page let the browser's own POST stand. */
  const submit = (f: ReturnType<typeof row>) => {
    let stopped = false;
    fire("submit", { target: f, preventDefault: () => void (stopped = true) });
    return stopped;
  };

  // ① AN ENABLE ASKS NOTHING. It takes access away from nobody, so the press is the navigation it always was.
  assertEquals(
    submit(row("bind")),
    false,
    "an enable keeps the browser's own POST: nothing to ask",
  );
  assertEquals(dialog().shown, false, "and no card is put in front of it");

  // ② THE WORKING ROW'S PRESS OPENS THE CARD AND SENDS NOTHING: the POST is stopped, and no request has left.
  const form = row("unbind");
  assertEquals(submit(form), true, "the press that turns access off stops the POST");
  const d = dialog();
  assertEquals(d.shown, true, "and puts the page's card up");
  assertEquals(posted.length, 0, "nothing is posted before the card is answered");
  assertEquals(d.card!.getAttribute("data-kind"), "confirm", "the card is up in its confirm mode");
  // THE TITLE IS THE ACTION PLUS ITS OBJECT, in lower case - the card's own words, not a sentence.
  assertEquals(d.title!.textContent, "disable remote access", "the title says what is being done");
  // AND THE BODY IS WHAT IS ACTUALLY LOST: the phone that is holding this machine, not "are you sure".
  assertEquals(
    loss.textContent,
    "Your phone will not be able to open this machine until you turn it back on.",
    "the card says what stops working",
  );
  assertEquals(
    loss.hidden,
    false,
    "and the sentence is drawn, not hidden with the fields it came in",
  );
  // TWO CONTROLS, IN THE PAGE'S ONE ORDER: cancel is a word, the action is the box - and red, because it takes
  // something away (`.commit.danger`, shared/web_panel_css.ts).
  assertEquals(
    d.buttons.map((b) => b.textContent),
    ["cancel", "disable"],
    "cancel first, then the action, and the action names what it does",
  );
  assertStringIncludes(d.go!.className, "danger", "the action is in the page's danger ink");
  assert(!d.go!.className.includes("rowaction"), "and it is a box, not the word beside it");

  // ③ CANCEL POSTS NOTHING AND CHANGES NOTHING: the row is exactly where it was.
  d.cancel!.onclick!();
  assertEquals(dialog().shown, false, "cancel shuts the card");
  assertEquals(posted.length, 0, "and nothing was posted");
  assertStringIncludes(
    byId.get("acctbtn")!.text(),
    "Remote access",
    "the row still says it",
  );

  // ④ THE CARD'S ACTION IS WHAT SENDS IT: ONE POST, to the route the row's form already carried.
  assertEquals(submit(form), true, "the press asks again");
  const again = dialog();
  again.go!.onclick!();
  assertEquals(posted, ["/apis/account/unbind"], "one POST, from the row's own form");
  // AND A PRESS THAT IS ALREADY IN FLIGHT CANNOT BE MADE TWICE, nor cancelled: both controls are disabled
  // until the new document arrives, which is what stops a second unbind.
  again.go!.onclick!();
  again.cancel!.onclick!();
  assertEquals(posted.length, 1, "the action sends one POST, however many times it is pressed");
  assertEquals(dialog().shown, true, "and the card stays up: the answer is on its way");
});

removeScratchAtEnd();
