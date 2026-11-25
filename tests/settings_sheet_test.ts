/**
 * THE SETTINGS SHEET, ON BOTH HOMES (card t20261022-t20261023-024629-d583).
 *
 * WHAT THIS FILE WAS, because the assertions below are the same questions with a different answer: it was
 * `relay_settings_view_test.ts`, and its premise was a DIVERGENCE - the machine served a settings PAGE and the
 * edge carried a settings VIEW, so the test's job began with "the local bundle must keep NO trace of the view"
 * and `LOOM_SETTINGS_VIEW` was the switch. Xiaohu: unify DOWN, the sheet wins everywhere. There is one
 * document, one sheet, and no switch to keep in step.
 *
 * WHAT IT HOLDS NOW, each one a claim rather than a property of the code:
 *
 *   the door       `#provbtn` is pointed at `#settings` on BOTH homes, so a press is an in-page move and the
 *                  link's own manners (Back, reload, a bookmark, cmd-click) survive. The markup still draws
 *                  `href="/settings"`, which is the address a person can copy and the one a page with no
 *                  script still has.
 *   the view       opens on the fragment, on arrival at a settings address, and on a press; it ships shut.
 *   the way out    `close` and Escape mean the same thing, and the address is what shuts the view - the class
 *                  is a mirror of it, not a second state that can disagree. On a settings ADDRESS there is no
 *                  fragment to drop, so the way out is the app's own address - WHICH DIFFERS BY HOME and is
 *                  the platform's to say (`client/platform.js` / `platform.relay.js` `appAddress`). And the
 *                  way out MOVES the address rather than writing the fragment: a write to `hash` is itself a
 *                  fragment navigation, and the browser scrolls the document to the top for an empty one -
 *                  measured, not argued (card t20261024-110104-aa28, the third report of the scroll and the
 *                  grey button).
 *   the door's look the press marks the door `.current` and the SHUT takes the mark back: an in-page close
 *                  arrives nowhere, so nothing else ever removed it, and after one close the door read as a
 *                  dead button (dim, opacity .55, pointer-events:none) as well as a grey one.
 *   what it costs  the markup is in every document whether the sheet is open or not, so the numbers are here
 *                  rather than in a comment somebody can drift from.
 *
 * WHY A RIG AND NOT A BROWSER: a browser is where the deployed page is proved, while this is what a future
 * edit to `client/panel.js` is held to without a network. The harness is the devices panel rig's, one file
 * over (`tests/loombot_devices_panel_test.ts`): the same fake DOM, the same `new Function`, because PANEL_JS is
 * a string the type checker never compiles.
 */
import { assert, assertEquals } from "@std/assert";
import { clientBundle, withoutComments, withoutExports } from "../tools/page_build.ts";
import { MACHINE_SETTINGS_VIEW, SETTINGS_VIEW } from "../shared/settings_view.ts";

/** THE PANEL AS BOTH BUILDS COMPILE IT - there is no branch around the view any more, so this is one bundle. */
const PANEL = withoutExports(
  await clientBundle({
    entry: new URL("../client/panel.js", import.meta.url).pathname,
    devOnly: true,
    minify: false,
  }),
);

// THE EDGE'S HALF OF `appAddress` IS NOT PROVED HERE, and it is worth saying why rather than leaving a gap:
// bundling the relay platform needs `@noble` pre-bundled by `tools/client_build.ts` (`deno bundle`, a
// subprocess per run), and what the difference between the two homes comes down to is one three-line function.
// The EDGE's document and its bundle are `tests/client_build_test.ts`'s subject, and the address is asserted
// there, on the bytes that build actually produces.

interface El {
  tag: string;
  className: string;
  classList: {
    contains: (c: string) => boolean;
    add: (...cs: string[]) => void;
    remove: (...cs: string[]) => void;
  };
  textContent: string;
  title: string;
  hidden?: boolean;
  children: El[];
  dataset: Record<string, string>;
  appendChild: (c: El) => void;
  setAttribute: (k: string, v: string) => void;
  getAttribute: (k: string) => string | null;
  onclick?: (e?: unknown) => void;
  onmousedown?: (e: { preventDefault: () => void }) => void;
}

/**
 * ENOUGH DOM FOR THE PANEL'S CHROME AND THE VIEW - and, unlike the devices rig's, a `location` whose `hash`
 * FIRES `hashchange` when it changes, which is the one behaviour this file is about (the browser does it;
 * the code depends on it rather than duplicating it with a handler of its own).
 */
function rig(startHash: string, startPath = "/client/") {
  const make = (tag: string): El => {
    const attrs = new Map<string, string>();
    let own = "";
    const el: El = {
      tag,
      className: "",
      title: "",
      children: [],
      dataset: {},
      get textContent() {
        return own;
      },
      set textContent(t: string) {
        own = t;
        el.children.length = 0;
      },
      appendChild(c: El) {
        el.children.push(c);
      },
      setAttribute(k: string, v: string) {
        attrs.set(k, v);
      },
      getAttribute: (k: string) => attrs.get(k) ?? null,
      // THE CLASS LIST, which a real element always has and which the page's shut reads (it takes the
      // press mark back off the door). Backed by `className` so the two cannot disagree, as in a DOM.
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
    };
    return el;
  };
  const byId = new Map<string, El>();
  const onDoc: Record<string, ((e: unknown) => void)[]> = {};
  const document = {
    createElement: make,
    createTextNode: (t: string) => {
      const n = make("#text");
      n.textContent = t;
      return n;
    },
    getElementById: (id: string) => byId.get(id) ?? null,
    body: make("body"),
    addEventListener: (name: string, fn: (e: unknown) => void) => {
      (onDoc[name] ??= []).push(fn);
    },
  };
  const onWindow: Record<string, (() => void)[]> = {};
  const fire = (name: string) => {
    for (const fn of onWindow[name] ?? []) fn();
  };
  const where: Record<string, unknown> = {
    // THE PATH IS A PARAMETER since card t20261020-020225-e8ee: this document is served at `/settings` too
    // (`apps/loom-relay/routing.ts` `SETTINGS_PATH`), and the view's own rule reads the path as well as the
    // fragment. It was hard-coded `/client/` while the fragment was the only spelling there was.
    pathname: startPath,
    href: "",
    search: "",
    _hash: startHash,
  };
  // A FRAGMENT THAT CHANGES IS AN EVENT, and one that does not is nothing - the browser's own rule, and the
  // one the view rests on: pressing `close` on an address that already has no fragment must do nothing.
  // A WRITE TO `hash` IS THE OTHER NAVIGATION IN DISGUISE, and the rig counts it: the browser performs a
  // fragment navigation for it, and the indicated part of an EMPTY fragment is the TOP of the document -
  // measured in a real browser (card t20261024-110104-aa28), one close that wrote `hash = ""` took a
  // conversation scrolled to y=285 of 713 down to y=0 with no document load and the same transcript
  // nodes. So the close may move the address by pushing, and must never write the fragment.
  let hashWrites = 0;
  Object.defineProperty(where, "hash", {
    get: () => where._hash,
    set: (v: string) => {
      hashWrites++;
      if (where._hash === v) return;
      where._hash = v;
      fire("hashchange");
    },
  });
  // A DOCUMENT LOAD IS A WRITE TO `href`, AND IT IS THE ONLY THING THAT IS (2026-10-24). `settingsViewClose`
  // used to do `location.href = platform.appAddress(...)`, which loads a document: it resets the
  // conversation's scroll and redraws the settings control from a document that on the edge carries no model
  // state, so it came back grey. It now pushes a history entry, which moves the address with no load. Those
  // are told apart here by the one thing that actually differs - whether `href` was ASSIGNED - rather than by
  // an event, because the rig is not a browser and a rig that modelled one would be testing the model.
  let loads = 0;
  let hrefNow = "";
  Object.defineProperty(where, "href", {
    get: () => hrefNow,
    set: (v: string) => {
      hrefNow = v;
      loads++;
    },
  });
  // EVERY ID THE CHROME AND THE VIEW ASK FOR, so a missing one is this file's fault rather than the page's
  // (the panel handles absent ids - it is one script on three pages - which is exactly why a rig that
  // forgot one would pass while proving nothing).
  for (
    const id of [
      "panel",
      "menu",
      "scrim",
      "wslist",
      "panelmsg",
      "provbtn",
      "settingsview",
      "viewclose",
      "provlist",
      "provadd",
      "provempty",
      "provwarn",
      "provnotices",
      "provmsg",
      "provform",
      "provlistwrap",
      "provname",
      "provmodel",
      "provurl",
      "provenv",
      "provmaxctx",
      "provmaxtok",
      "provprotocols",
      "provservicemenu",
    ]
  ) {
    byId.set(id, make("div"));
  }
  byId.get("settingsview")!.className = "viewscrim shut";
  // THE TWO ELEMENTS THE SERVED BYTES CARRY `hidden`, and the rig has to carry it too: a rig that leaves
  // them visible makes the ENDPOINT MENU's Escape layer (rank 40, `!!menu.hidden` the other way round)
  // report itself open over the view's, so Escape closes a menu nobody opened - measured here, 2026-10-19,
  // as a failing Escape test whose cause was the rig rather than the page.
  byId.get("provservicemenu")!.hidden = true;
  byId.get("provform")!.hidden = true;
  const asked: string[] = [];
  const run = () => {
    const make2 = new Function(
      "document",
      "innerWidth",
      "fetch",
      "location",
      "confirm",
      "setInterval",
      "localStorage",
      "addEventListener",
      // A PAGE MOVES ITS OWN ADDRESS WITH `history.pushState` (2026-10-24), because closing the settings view
      // changes the address WITHOUT loading a document - which is the whole point: a load resets the scroll and
      // redraws the controls. The rig has to model that, and modelling it is what lets this file assert that the
      // address moved and nothing reloaded. `pushState` must NOT fire an event; the browser does not.
      "history",
      PANEL,
    );
    make2(
      document,
      1280,
      (url: string) => {
        asked.push(url);
        // A REQUEST THAT NEVER ANSWERS: this file is about the view's own state, and a rig whose fetches
        // resolve would be asserting the provider section's drawing as well - which
        // `tests/loombot_provider_page_test.ts` already does, on the page that section was written for.
        return new Promise(() => {});
      },
      where,
      () => true,
      () => 0,
      { getItem: () => null, setItem: () => {}, removeItem: () => {} },
      (name: string, fn: () => void) => {
        (onWindow[name] ??= []).push(fn);
      },
      // THE ADDRESS FOLLOWS A `pushState`, AS IT DOES IN A BROWSER, and no document is loaded: `where` is the
      // one object the page reads as `location`, so this is the whole of "the address moved".
      {
        length: 2,
        pushState: (_s: unknown, _t: string, url?: string) => {
          if (!url) return;
          hrefNow = url;
          where.pathname = url.split("?")[0].split("#")[0];
          // AND THE FRAGMENT GOES WITH THE URL, as it does in a browser: a pushState whose url names no
          // fragment leaves the address with none. That is what lets the close move off #settings
          // without WRITING the fragment - a write is a fragment navigation, and the browser scrolls.
          const at = url.indexOf("#");
          where._hash = at < 0 ? "" : url.slice(at);
        },
        replaceState: (_s: unknown, _t: string, url?: string) => {
          if (!url) return;
          hrefNow = url;
          where.pathname = url.split("?")[0].split("#")[0];
        },
        back: () => {},
      },
    );
  };
  return {
    document,
    byId,
    where,
    run,
    fire,
    onDoc,
    asked,
    loads: () => loads,
    hashWrites: () => hashWrites,
  };
}

const viewClass = (r: ReturnType<typeof rig>) => r.byId.get("settingsview")!.className;

Deno.test("the settings sheet: shut at rest, and the door is a fragment", () => {
  const r = rig("");
  r.run();
  assertEquals(viewClass(r), "viewscrim shut", "the view must ship shut");
  assertEquals(
    r.byId.get("provbtn")!.getAttribute("href"),
    "#settings",
    "the door does not point at this page's own view",
  );
});

Deno.test("the settings sheet: it opens on the fragment and shuts with the address", () => {
  const r = rig("");
  r.run();
  // A PRESS: the anchor's own fragment move, which the browser makes - no handler of ours.
  r.where.hash = "#settings";
  assertEquals(viewClass(r), "viewscrim", "the fragment did not open the view");
  // AND THE PRESS MARKS THE DOOR, which is `closesDrawer`'s own act - this rig has no click walk, so the
  // mark is set the way that handler leaves it. What the close owes is the mark's reverse:
  // measured in a real browser (card t20261024-110104-aa28), the mark stayed on after a close - dim,
  // opacity .55, pointer-events:none - and the door read as a dead button from then on.
  r.byId.get("provbtn")!.className = "open current";
  const writes = r.hashWrites();
  // AND `close` IS THE ADDRESS TOO - BUT BY A PUSH, NOT A WRITE. The old close dropped the fragment with
  // `location.hash = ""`, which is a FRAGMENT NAVIGATION: the indicated part of an empty fragment is the
  // TOP of the document, and the browser scrolled the conversation from y=285 to y=0 - no document load,
  // no rebuild, the same transcript nodes, so neither a load counter nor a DOM diff could see it. That
  // is the branch 951df19 did not touch, because the door opens a fragment and the fix went into the
  // settings-ADDRESS branch only. The property that holds now, on both homes:
  r.byId.get("viewclose")!.onclick!();
  assertEquals(
    r.hashWrites(),
    writes,
    "the close wrote location.hash - a fragment navigation, and the browser scrolls to the top for one",
  );
  assertEquals(r.where.hash, "", "the address kept the fragment after the close");
  assertEquals(r.loads(), 0, "the close loaded a document");
  assertEquals(viewClass(r), "viewscrim shut", "the view is still open after close");
  assertEquals(
    r.byId.get("provbtn")!.className,
    "open",
    "the door kept the press mark after the place shut",
  );
});

Deno.test("the settings sheet: a page that ARRIVES on the fragment opens it", () => {
  const r = rig("#settings");
  r.run();
  assertEquals(viewClass(r), "viewscrim", "a pasted #settings link did not open the view");
});

Deno.test("the settings sheet: Escape is the same move as close", () => {
  const r = rig("#settings");
  r.run();
  assertEquals(viewClass(r), "viewscrim");
  r.byId.get("provbtn")!.className = "open current";
  const keydown = r.onDoc["keydown"];
  assert(keydown && keydown.length > 0, "the panel registered no Escape handler at all");
  const writes = r.hashWrites();
  for (const fn of keydown) fn({ key: "Escape" });
  assertEquals(
    r.hashWrites(),
    writes,
    "Escape wrote the fragment - the same scroll-to-top a close had",
  );
  assertEquals(r.where.hash, "", "Escape did not drop the fragment");
  assertEquals(r.loads(), 0, "Escape loaded a document");
  assertEquals(viewClass(r), "viewscrim shut", "Escape left the view open");
  assertEquals(r.byId.get("provbtn")!.className, "open", "Escape left the press mark on the door");
});

Deno.test("the settings sheet: the settings ADDRESS opens it, and close there is a move", () => {
  const r = rig("", "/settings");
  r.run();
  // THE ADDRESS IS THE STATE, and this home now serves one (card t20261020-020225-e8ee). A person who pasted,
  // bookmarked or was sent `/settings` must land on the SETTINGS PLACE: a settings address that opened the app
  // with the settings shut would be the one way serving it could be worse than the 404 it replaced.
  assertEquals(viewClass(r), "viewscrim", "the settings address did not open the view");
  // AND CLOSING THERE IS A MOVE AND NOT A FRAGMENT DROPPED, because there is no fragment: the address must
  // leave the settings place, and a `close` that only shut the card would leave a settings address showing
  // the app.
  //
  // WHERE IT GOES DEPENDS ON WHAT THE PAGE KNOWS (card t20261024-110104-aa28, the machine's picker question).
  // With a conversation to return to, the close is the move pressing the TOP ROW makes - the session the
  // person most recently had - because `appAddress` on the machine is `/`, the PICKER, and "close settings"
  // reading "go to the picker" is the defect the card names. THAT half needs the conversation page's
  // `switchTo`, which this panel-only rig does not bundle, so it is measured in a real browser
  // (test/browser-test/, card evidence: close on /settings landed on /session/<id> with the welcome hidden and the
  // transcript on screen). What a page with no conversation module behind it - or with no session to name -
  // does is HERE, and it is the app's own address: pushed, not navigated.
  //
  // **AND THAT ADDRESS DIFFERS BY HOME** (`platform.appAddress`): the machine's app is `/` - loombot serves the
  // picker there and the settings address is one character away - while the edge's is its one document at
  // `/client/`, under the device the page was served for. This rig bundles the LOCAL platform unless told
  // otherwise, so `/` is the machine's answer; the case below is the edge's.
  r.byId.get("viewclose")!.onclick!();
  assertEquals(r.where.href, "/", "close on the settings address did not go to the app");
  // AND IT DID NOT LOAD A DOCUMENT, which is the half that is invisible and the half that regressed: the fix
  // for the 404 this used to cause replaced a no-load close with `location.href = ...`, and NOTHING pinned the
  // difference, so the suite was green while a person lost their place and their settings control came back grey.
  assertEquals(
    r.loads(),
    0,
    "closing the settings address must move the address without loading a document",
  );
});

Deno.test("the settings sheet: a page with no embedded state says so, and does not invent one", () => {
  const r = rig("");
  r.run();
  // **THE SLOT IS NOT LOOMBOT'S SENTENCE.** On loombot this paragraph is written from the state the server
  // EMBEDDED, so "No model is configured yet - choose a protocol and a model below, then Save" is a fact about
  // that machine. On this home the relay holds no model list at all: it is STATELESS, and a list it wrote into
  // these bytes would be one it invented. So the slot says what the PAGE knows until an answer arrives, and
  // the machine that has a model and is merely away is no longer described as a machine with none.
  const slot = r.byId.get("provempty")!.textContent;
  assert(
    slot.indexOf("the model list lives on your machine") === 0,
    "the model section speaks for a machine it has not read: " + slot,
  );
  assert(
    slot.indexOf("No model is configured yet") !== 0,
    "loombot's sentence is in the relay client's bytes: " + slot,
  );
  // AND THE DOOR'S LABEL IS THE SAME FACT ON EVERY PAGE. The markup draws 'add model' - the words for a
  // machine with nothing configured - and this page has not read the machine.
  assertEquals(
    r.byId.get("provbtn")!.textContent,
    "model: not read",
    "the door claims a state this page has not read",
  );
});

/**
 * **WHAT THE SHEET COSTS, AND THE SPLIT THE CARD ASKS FOR** (card t20261022-t20261023-024629-d583).
 *
 * THE MARKUP IS THE EXPENSIVE HALF AND IT IS IN EVERY DOCUMENT, open or shut: the sheet is markup, and no
 * import strategy can take it out of the bytes a browser parses on the way to the conversation. The CODE is
 * the cheap half: measured on the day of the change by building the same bundle with the view's block and
 * without it, 91,628 -> 92,845 bytes, i.e. 1,217 B - which is what a dynamic `import()` could save at the
 * price of a request on the boot path. The numbers are pinned so a change that doubles either has to say so.
 */
Deno.test("the settings sheet: the markup is the half that cannot be lazy, and both halves are counted", async () => {
  const machine = withoutComments(MACHINE_SETTINGS_VIEW).length;
  const edge = withoutComments(SETTINGS_VIEW).length;
  assert(
    machine > edge,
    "the machine's sheet carries the devices and the daemon pair; the edge's carries neither",
  );
  assert(
    machine < 7_500,
    "the machine's sheet is in EVERY document at " + machine +
      " bytes (5,625 with the traces consent: model 2,887, the consent section 1,240, " +
      "devices 1,100, the daemon pair 139, and the card's own 287; RAISED 6,000 -> 7,500 on " +
      "2026-10-25 for the notifications row - the toggle, the one honest sentence about iOS, and " +
      "the phase's hand-over block, which is the machine's section and so on the machine's " +
      "document alone. Measured 6,188 on 2026-11-24, when the sheet gained its two rows " +
      "(`settingsNav`, +346 B here: model and 私人信息) - the ceiling was NOT raised for them, " +
      "because they fit inside the 7,500 already bought)",
  );
  // THE CONSENT SECTION IS ON BOTH HOMES (card t20261022-t20261023-042640-be0c): it is a workdir's own
  // switch and a phone has to be able to reach it, so the edge's document carries it too - 1,240 bytes of
  // it, which is what moved this number.
  // RAISED 4,700 -> 5,100 ON 2026-10-28, and the purchase is named: THE SHEET'S OWN HEADER (card
  // t20261028-223848-8416) - the inline mark, the title and the close control, +379 B, of which the mark is
  // most. It is markup nobody can take out of the document, which is what this ceiling is for; it is also the
  // one screen a phone opens with nothing else on it. Measured after the change: 4,764.
  // RAISED 5,100 -> 5,200 ON 2026-11-06, and the purchase is named: THE CHATGPT SIGN-IN BLOCK'S LINE OF HOW
  // (Xiaohu's "模型配置页面如果选了ChatGPT需要有一个提示如何login") - one `.provnote` paragraph under the
  // state, the sentence that says what pressing the button does or, on a machine with no codex, the command
  // that installs it: +49 B of markup on BOTH documents, because the sign-in block is the edge's sheet too.
  // Measured 5,139 after it, which is 61 B of headroom for the next line this block has to say.
  // RAISED 5,200 -> 5,600 ON 2026-11-24, and the purchase is named: **THE SHEET'S TWO ROWS** (the owner's
  // `Settings > model`, `shared/settings_view.ts` `settingsNav`) - 245 B on the edge's document and 346 B on
  // the machine's, where the `私人信息` row is a third. It is markup nobody can take out of the document, which
  // is what this ceiling is for, and it is the sheet's whole top level: without it the first thing inside
  // `Settings` is a form, which is what the sheet was before this change. Measured 5,381 after it.
  assert(
    edge < 5_600,
    "the edge's sheet is " + edge +
      " bytes (measured 5,381 with the settings rows, 5,139 with the sign-in block's line of how, " +
      "4,764 with the header, 4,385 before it)",
  );
  // AND THE CODE IS THE SMALLER HALF: the block that opens and closes the sheet, with the door's fragment, the
  // Escape and close paths and the sentences about a machine this page has not read. 1,217 B MINIFIED, measured
  // on the day by building the same bundle with the block and without it - so the assertion is a ceiling on
  // the SERVED (minified, dev) bundle. `PANEL` above is the RIG's bundle, which deliberately keeps its names
  // (`tools/page_build.ts` argues that), so the number here is a separate build of the same entry.
  const served = await clientBundle({
    entry: new URL("../client/panel.js", import.meta.url).pathname,
    devOnly: true,
  });
  // RAISED 51,000 -> 55,000 ON 2026-10-24, with the day's purchases named, because a ceiling without a
  // ledger is just a wall: the composer form's submit refusal (b2ed9b6 - the autofill suppression's second
  // rung, refused in the module because inline handlers are forbidden), the settings-close seam (d152446 -
  // the place closes onto the conversation the page can name), and the refused start being SAID in the
  // composer's line instead of swallowed (4e6e3d9) - the last of which blew the first raise by 255 bytes
  // the same evening it was written, which is the ledger doing its job. All three are Xiaohu-visible.
  // 55,000 -> 56,000 THE SAME EVENING: the probe's settled reading (a 1200ms debounce logging the state
  // AFTER iOS stops animating) is the purchase - and it is TEMPORARY, like the probe it belongs to: both
  // come out when the gap is confirmed fixed. The ledger line stays so the return is also recorded.
  // RAISED 56,000 -> 57,000 ON 2026-10-25, with the purchase named: the notifications row's code -
  // the subscribe flow (permission first, the spike's lesson), the hand-over of a subscription over
  // the session socket with its correlated answer, the write-only key POST, and the honest
  // sentences. Measured 55,595; the row is product, not a probe, so the ledger line stays.
  // RAISED 57,000 -> 58,000 ON 2026-11-09, with the purchase named: THE SEAM'S TABLE (card
  // t20261109-044153-2eba) - 17 paths that used to be spelled once per runtime, now read from one generated
  // copy (`relay/seam.generated.ts`), which is +430 bytes measured against 56,936 at HEAD. The copy carries
  // ONLY the paths this runtime crosses (`ends`), which is why `/apis/push/deliver` and `/apis/presence` are
  // NOT in these bytes: a table for all three runtimes put them in a page that never asks for them, and that
  // is a ledger line rather than a footnote.
  // RAISED 58,000 -> 59,000 ON 2026-11-23, with the purchase named: THE PICKER'S OWN LIST (card
  // t20261123-213253-de24) - the sessions that are open, or the four most recently used, drawn in the panel's
  // own row on the page a person lands on. +1,269 bytes of served panel code measured against 56,936 at HEAD
  // (`drawWelcome`, `welcomeAbout`, and the third argument `panelRow` grew). It is not a settings-sized
  // block and it is not lazy, so the ledger line is what keeps this ceiling honest rather than a wall.
  // 59,000 -> 60,000 (2026-11-24, the row menu on the owner's phone): `panelPlaceSheet`, and 59,083 was already
  // 83 over the old line -- the same 941 bytes the page-script ceiling above paid for, counted a second time in a
  // second artifact. A third settings-sized block still fails this.
  assert(
    served.length < 60_000,
    "the panel's served bundle is " + served.length +
      " bytes (56,936 at HEAD, of which the settings block was 1,217 and the traces " +
      "consent's own code 2,350): a third settings-sized block has arrived",
  );
});

Deno.test("the settings sheet says NOTHING about notifications, in either document", () => {
  // **NO SECTION, IN ANY MODE** (the owner, 2026-10-31, restating it: "loombot settings 里不再提供通知
  // 选项。loombot账户里才有通知选项。"). Not a toggle, not a disabled toggle, and NOT a paragraph
  // saying where the feature went: the row, the key format, the socket hand-over and the two routes
  // are deleted with `loombot/push.ts`, and a machine with no account has nothing to switch.
  //
  // THE SIGNPOST IS THE ACCOUNT ROW, which is in the panel on every page and is not this sheet's
  // business: `tests/loombot_account_line_test.ts` owns it, and this test owns the ABSENCE.
  for (
    const [what, html] of [
      ["the machine's document", MACHINE_SETTINGS_VIEW],
      ["the edge's document", SETTINGS_VIEW],
    ] as const
  ) {
    for (
      const id of [
        "settingsnotify",
        "notifybox",
        "notifysay",
        "notifywarn",
        "notifysetup",
      ]
    ) {
      assert(
        !html.includes(id),
        what + " carries a notifications element again (" + id + ")",
      );
    }
    assert(
      !/<h2>notifications<\/h2>/.test(html),
      what + " has a notifications heading again",
    );
    assert(
      !/notifications/i.test(html),
      what + " mentions notifications at all, and this sheet says nothing about them: " +
        JSON.stringify(html.match(/.{0,60}notifications.{0,60}/i)?.[0]),
    );
  }
});

Deno.test("the notifications row is gone from the SCRIPT, not merely unrendered", () => {
  // **THE CLIENT HALF WENT WITH IT** (the owner, 2026-10-31): the toggle, the permission prompt, the
  // subscription handed over a session's socket, the key POST and the mint-the-key-the-first-time
  // flow all lived in `client/panel.js`. A section with no control in the bytes must not be
  // switchable by a script that still fetches, so what is pinned here is the ABSENCE: nothing in the
  // served script names the two deleted routes, a push service or the socket frame.
  assert(!PANEL.includes("/apis/push"), "the panel still reads the deleted push routes");
  assert(!PANEL.includes("pushManager"), "the panel still subscribes to a push service");
  assert(
    !PANEL.includes("notify-subscribe") && !PANEL.includes("notify-off"),
    "the panel still hands a subscription over a session's socket",
  );
});
