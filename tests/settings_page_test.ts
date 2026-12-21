/**
 * THE SETTINGS PAGE: ONE FULL-SCREEN PAGE WITH LABELLED BLOCKS (the owner, 2026-11-24; a view of the app, not a
 * page in the drawer, since 2026-11-25).
 *
 * WHAT THIS FILE WAS. It was `settings_sheet_test.ts`, and its subject was a SHEET: `#settingsview`, a
 * `viewscrim` fixed over the whole document, with its own header, its own `close`, and a top level of rows that
 * each went somewhere. The owner used it and called it a mess, so the sheet is DELETED - not redirected, not kept
 * for compatibility - and what replaces it is the drawer's second page. The questions below are the same kind of
 * question with a different answer, which is why so much of the harness survived the rewrite.
 *
 * WHAT IT HOLDS, each one a claim rather than a property of the code:
 *
 *   one page        `#settingspage` is a TOP-LEVEL view of the app (the owner, 2026-11-25): showing it HIDES the
 *                   drawer (`#panel`) and closes the phone's drawer, so the page is the screen and nothing is drawn
 *                   beside it. It ships hidden. It was a page inside the drawer for a day and that is the version
 *                   he rejected - the whole page in a 300-px column.
 *   one way out     the APP BAR's action slot carries it (the owner, 2026-11-25): `#settingsclose` lives in `#top`,
 *                   is shown while `body[data-view="settings"]`, and puts the page away - bringing the drawer back
 *                   and moving the address by a PUSH and never by a write to `hash` (a fragment navigation, which
 *                   scrolls the document to the top - measured, card t20261024-110104-aa28).
 *   one bar         the page draws NO bar of its own: no header, no back control, no word in a corner. Its heading
 *                   is `settings` in the CONTENT, and the bar above it is the app's own markup.
 *   no second level two blocks with SMALL labels (`model`, `sensitive info`), a rule under each, and nothing
 *                   behind `advanced` or `more`. Nothing inside a block is a big heading.
 *   the value       a value is never shown again; the form's box is a PLAIN field, so a draft can be read back
 *                   (2026-11-29: a mask costs a typo in the one field where a typo is silent and permanent), and the
 *                   rows are drawn from a list of names, markers and `#` shapes that has no field a literal could
 *                   arrive in.
 *   what it costs   the markup is in every document whether the page is open or not, so the numbers are here
 *                   rather than in a comment somebody can drift from.
 *
 * WHY A RIG AND NOT A BROWSER: a browser is where the deployed page is proved (test/browser-test/
 * settings_page_shots.ts), while this is what a future edit to `client/panel.js` is held to without a network. The
 * harness is the devices panel rig's, one file over (`tests/loombot_devices_panel_test.ts`): the same fake DOM, the
 * same `new Function`, because PANEL_JS is a string the type checker never compiles.
 */
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { clientBundle, withoutComments, withoutExports } from "../tools/page_build.ts";
import { MACHINE_SETTINGS_PAGE, SETTINGS_PAGE } from "../shared/settings_view.ts";
import { SHEET_TEXT } from "../shared/sheet_text.ts";
import { minified } from "./css_rules.ts";

/** THE PANEL AS BOTH BUILDS COMPILE IT. */
const PANEL = withoutExports(
  await clientBundle({
    entry: new URL("../client/panel.js", import.meta.url).pathname,
    devOnly: true,
    minify: false,
  }),
);

// THE EDGE'S HALF OF `appAddress` IS NOT PROVED HERE: bundling the relay platform needs `@noble` pre-bundled by
// `tools/client_build.ts`, and what the difference between the two homes comes down to is one three-line function.
// The EDGE's document and its bundle are `tests/client_build_test.ts`'s subject.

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
    // **A FRAGMENT IS A NODE THAT HOLDS CHILDREN AND IS NOT ONE** (2026-12-03): `Row` takes its action line as
    // whatever the caller hands it, and a caller with several presses hands a fragment. A fake document that
    // cannot make one is a rig that cannot run the page.
    createDocumentFragment: () => make("#fragment"),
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
    // THE PATH IS A PARAMETER since card t20261020-020225-e8ee: the MACHINE's host serves this document at
    // `/settings` too (`loombot/routes.ts`, which also answers `/settings/models` and `/settings/devices`), and
    // the view's own rule reads the path as well as the fragment. It was hard-coded `/client/` while the
    // fragment was the only spelling there was. THE RELAY STOPPED ANSWERING `/settings` on 2026-12-07 (card
    // t20261207-152717-c152): the markup draws the fragment now, so no edge address is needed for this row.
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
      "settingspage",
      "settingsclose",
      "piilist",
      "piimsg",
      "piiadd",
      "piiname",
      "piivalue",
      "provlist",
      "provadd",
      "provempty",
      "provwarn",
      "provnotices",
      "provmsg",
      "provform",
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
  // THE PAGE SHIPS HIDDEN AND THE DRAWER IS WHAT SHOWS: opening the page is what hides the panel.
  byId.get("settingspage")!.hidden = true;
  byId.get("panel")!.hidden = false;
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

const pageShown = (r: ReturnType<typeof rig>) => r.byId.get("settingspage")!.hidden !== true;
/** THE DRAWER (and, on a desktop, the sidebar): hidden while the settings page is the screen. */
const panelShown = (r: ReturnType<typeof rig>) => r.byId.get("panel")!.hidden !== true;

Deno.test("the settings page: it ships closed, and the door is a fragment", () => {
  const r = rig("");
  r.run();
  assertEquals(pageShown(r), false, "the settings page must ship hidden");
  assertEquals(panelShown(r), true, "the drawer is what a page arrives showing");
  assertEquals(
    r.byId.get("provbtn")!.getAttribute("href"),
    "#settings",
    "the door does not point at this page's own place",
  );
});

Deno.test("the settings page: the fragment opens it AS THE SCREEN, and the bar's close returns to the session", () => {
  const r = rig("");
  r.run();
  // A PRESS: the anchor's own fragment move, which the browser makes - no handler of ours.
  r.where.hash = "#settings";
  assertEquals(pageShown(r), true, "the fragment did not show the settings page");
  assertEquals(
    panelShown(r),
    false,
    "the drawer is still drawn beside a page that is the whole screen",
  );
  assertEquals(
    r.document.body.dataset.drawer,
    "closed",
    "the phone's drawer stayed open behind the settings page",
  );
  // AND THE PRESS MARKS THE DOOR, which is `closesDrawer`'s own act - this rig has no click walk, so the mark is set
  // the way that handler leaves it. What the close owes is the mark's reverse: measured in a real browser
  // (card t20261024-110104-aa28), the mark stayed on after a close - dim, opacity .55, pointer-events:none - and the
  // door read as a dead button from then on.
  r.byId.get("provbtn")!.className = "open current";
  const writes = r.hashWrites();
  r.byId.get("settingsclose")!.onclick!();
  assertEquals(pageShown(r), false, "the bar's close left the settings page showing");
  assertEquals(panelShown(r), true, "the bar's close did not bring the drawer back");
  assertEquals(
    r.hashWrites(),
    writes,
    "the back control wrote location.hash - a fragment navigation, and the browser scrolls to the top for one",
  );
  assertEquals(r.where.hash, "", "the address kept the fragment after the back control");
  assertEquals(r.loads(), 0, "the back control loaded a document");
  assertEquals(
    r.byId.get("provbtn")!.className,
    "open",
    "the door kept the press mark after the page closed",
  );
});

Deno.test("the settings page: a page that ARRIVES on the fragment shows it", () => {
  const r = rig("#settings");
  r.run();
  assertEquals(pageShown(r), true, "a pasted #settings link did not show the settings page");
  assertEquals(panelShown(r), false, "the drawer is drawn beside the page");
});

Deno.test("the settings page: the settings ADDRESS shows it, and the close leaves the address", () => {
  const r = rig("", "/settings");
  r.run();
  // THE ADDRESS IS THE STATE, and both homes serve one. A person who pasted, bookmarked or was sent `/settings` must
  // land on the settings place: a settings address that opened the app with the settings shut would be the one way
  // serving it could be worse than a 404.
  assertEquals(pageShown(r), true, "the settings address did not show the page");
  r.byId.get("settingsclose")!.onclick!();
  assertEquals(
    pageShown(r),
    false,
    "the bar's close left the settings page showing on a settings address",
  );
  assertEquals(r.loads(), 0, "leaving a settings address loaded a document");
  assertEquals(r.where.pathname, "/", "the address did not leave the settings place");
});

Deno.test("the settings page: Escape belongs to the drawer, and it moves no address", () => {
  const r = rig("#settings");
  r.run();
  // THE DRAWER IS FORCED OPEN HERE, because opening the page closes it (the owner, 2026-11-25) - what this holds
  // is that Escape remains the DRAWER's key and not a second way out of the page, which is what a person pressing
  // it twice would otherwise get.
  r.document.body.dataset.drawer = "open";
  assertEquals(pageShown(r), true);
  const keydown = r.onDoc["keydown"];
  assert(keydown && keydown.length > 0, "the panel registered no Escape handler at all");
  const writes = r.hashWrites();
  for (const fn of keydown) fn({ key: "Escape" });
  assertEquals(r.hashWrites(), writes, "Escape wrote the fragment");
  assertEquals(r.loads(), 0, "Escape loaded a document");
  // THE DRAWER SHUTS AND THE PAGE KEEPS ITS PLACE: the page is not a layer on the Escape stack, and a second
  // Escape is not needed to leave it - the app bar's close control is the one that does.
  assertEquals(r.document.body.dataset.drawer, "closed", "Escape did not close the drawer");
  assertEquals(
    pageShown(r),
    true,
    "Escape shut the settings page instead of the drawer it lives in",
  );
});

Deno.test("the settings page: NO bar of its own - a title in the content, and the way out in the app bar", () => {
  for (
    const [home, html] of [["the machine's", MACHINE_SETTINGS_PAGE], ["the edge's", SETTINGS_PAGE]]
  ) {
    const open = html.replace(/<!--[\s\S]*?-->/g, " ");
    // **THE PAGE DRAWS NO BAR** (the owner, 2026-11-25: one bar, shared - "reuse the nav bar, do not paint a
    // lookalike"). The first full-screen version had its own header, its own back control at the left and the word
    // settings at the right; all three are gone, and the way out is the close control in the APP's bar
    // (shared/web_page_html.ts #topaction), which is not this markup.
    for (
      const gone of [
        "settingshead",
        "settingsback",
        "settingsname",
        "&#8249; sessions",
        "‹ sessions",
      ]
    ) {
      assertEquals(
        open.includes(gone),
        false,
        home + " page still draws its own bar: " + gone + " is in its markup",
      );
    }
    // AND WHAT IT HAS INSTEAD IS ITS OWN TITLE, in the content, above the first block: a bar whose action says
    // close must not also have to say where you are.
    assert(
      open.includes('<h1 id="settingstitle" class="settingstitle">settings</h1>'),
      home + " page has no settings title of its own",
    );
    assert(
      open.indexOf('id="settingstitle"') < open.indexOf('id="settingsmodel"'),
      home + " page's title is not above the first block",
    );
    for (const gone of ["viewclose", "settingsnav", "settingsrow", ">close<"]) {
      assertEquals(
        open.includes(gone),
        false,
        home + " page still carries " + gone +
          ": the sheet's rows and its close are DELETED, not kept",
      );
    }
  }
});

Deno.test("the settings page: two small labelled blocks, and NO rule under a label", () => {
  for (
    const [home, html] of [["the machine's", MACHINE_SETTINGS_PAGE], ["the edge's", SETTINGS_PAGE]]
  ) {
    const open = html.replace(/<!--[\s\S]*?-->/g, " ");
    for (const label of ["model", "sensitive info"]) {
      const at = open.indexOf('<p class="blocklab">' + label + "</p>");
      assert(at > 0, home + " page has no `" + label + "` block label");
      // **NO RULE UNDER THE LABEL** (the owner, 2026-11-28): an upper-case, letter-spaced label is already a
      // marker, so a hairline under it was a SECOND marker for the same thing - and with the rows' own hairlines
      // the page read as eight lines of equal weight. The separation is the air between blocks (.settingsinner's
      // --gap-block), and the per-role gate measures both halves on the painted page
      // (test/browser-test/role_gate.ts: "NO rule under a label", "the air between two adjacent blocks").
      const body = open.slice(at, open.indexOf("</section>", at));
      assertEquals(
        /<hr/.test(body),
        false,
        home + " page draws a rule in the `" + label +
          "` block, i.e. between the label and its body",
      );
      // AND THE BLOCK'S BODY IS UNDER THE LABEL, not inside another screen: the block's own content is the next
      // thing in the document, and nothing on this page hides a block's body behind a press.
      assert(body.length > 40, home + " page's `" + label + "` block has nothing under its label");
    }
    // **A LABEL AND NOT A HEADING**: an <h2> inside the page is the second style the owner struck out - the panel's
    // own `sessions` heading is the one <h2> in the drawer and it is in the DRAWER'S page.
    assertEquals(
      (open.match(/<h2>/g) || []).length,
      0,
      home + " page carries a big heading where a small label belongs",
    );
  }
});

Deno.test("the settings page: blocks are separated by the block token, which is a ratio of the row gap", () => {
  // **SPACING EXPRESSES GROUPING** (the owner, 2026-11-28). Two blocks must be further apart than two rows, and the
  // number is a TOKEN rather than a number typed where it is spent: --gap-block is 2.5 x --gap-row, and --gap-row
  // IS the scale's own --sp-3. The role gate measures the painted page (one value between every pair of blocks,
  // and that value 2.5 x the step a row spends); this is the same rule read off the sheet, in a second.
  assertStringIncludes(minified(SHEET_TEXT.product), "--gap-row:var(--sp-3)");
  assertStringIncludes(minified(SHEET_TEXT.product), "--gap-block:calc(2.5*var(--gap-row))");
  const at = SHEET_TEXT.panel.indexOf(".settingsinner {");
  assert(at > 0, "the settings page's one column is gone");
  const rule = SHEET_TEXT.panel.slice(at, SHEET_TEXT.panel.indexOf("}", at));
  assertStringIncludes(minified(rule), "gap:var(--gap-block)");
  // AND THE RULE UNDER A LABEL IS DELETED, not hidden: no sheet may spend it and no element may wear it.
  assertEquals(
    SHEET_TEXT.panel.includes(".blockrule"),
    false,
    "the block rule's own rule is still in the sheet",
  );
  for (const html of [MACHINE_SETTINGS_PAGE, SETTINGS_PAGE]) {
    assertEquals(
      html.includes("blockrule"),
      false,
      "a page still carries a rule under a block label",
    );
  }
});

Deno.test("the model block: the rows are the list, the add row is a row, and there is no second list heading", () => {
  for (
    const [home, html] of [["the machine's", MACHINE_SETTINGS_PAGE], ["the edge's", SETTINGS_PAGE]]
  ) {
    const open = html.replace(/<!--[\s\S]*?-->/g, " ");
    assert(
      // **THE LIST IS A LIST** (2026-12-02): the container is a <ul class="blocklist">, which is what makes the
      // rows a list a screen reader counts.
      open.includes('<ul id="provlist" class="modellist blocklist"></ul>'),
      home + " page has no model list",
    );
    // THE ADD ROW wears the row's own class: `add a model` is the last row of the list rather than a button under it,
    // which is what makes "a row says one fact" true of the whole block.
    // **THE ADD ROW IS THE VOCABULARY PRESS IN A BLOCK-ACTION ROW** (2026-12-20: `.blockaction` for its ink and
    // type, `.blockact` for the row's 44px only).
    // **THE ADD ROW WEARS `.blockact`, THE PAGE'S ONE BLOCK-ACTION DRAWING** (the owner, 2026-11-26): `add a model`
    // and the devices block's `revoke all` are the SAME row - the list's hairline, its 44px, and the list's own left
    // edge - because both ADD or CLEAR rows. It was `.modeladd` while the model block had the idea to itself.
    assert(
      open.includes(
        '<button id="provadd" class="blockaction blockact" type="button">add a model</button>',
      ),
      home + " page's `add a model` is not a block-action row",
    );
    for (const gone of ["provlistwrap", "configured models"]) {
      assertEquals(
        open.includes(gone),
        false,
        home + " page repeats the block's own subject: " + gone,
      );
    }
    // AND THE ROW SAYS ONE FACT: the name, a mark, and the two small verbs. The old row's meta line - protocol,
    // model, endpoint and window joined with dots - is what the owner called cards repeating the model in a second
    // style, so it is gone from the script that draws the rows.
    assertEquals(
      PANEL.includes("provrowmeta"),
      false,
      "the client still draws the row's meta line (protocol · model · endpoint · window)",
    );
  }
});

Deno.test("one dialog: the card is built in exactly ONE place, and a page serves FIELDS, not a card", async () => {
  for (
    const [home, html] of [["the machine's", MACHINE_SETTINGS_PAGE], ["the edge's", SETTINGS_PAGE]]
  ) {
    const open = html.replace(/<!--[\s\S]*?-->/g, " ");
    // THE PAGE'S OWN FIELDS, in ONE container the card borrows: the two field groups and the one sentence a
    // destructive confirm carries.
    for (const id of ['id="dialogfields"', 'id="provform"', 'id="piiadd"', 'id="dialogloss"']) {
      assert(open.includes(id), home + " page has no " + id);
    }
    // AND THEY SHIP SHUT: they are not a block of the page, they are what a card holds.
    assert(open.includes('<div id="dialogfields" hidden>'), home + " page's fields are not shut");
    assertEquals(open.split('id="provform"').length - 1, 1, home + " page has a second model form");
    assertEquals(open.split('id="piiadd"').length - 1, 1, home + " page has a second value form");
    // **AND THERE IS NO DIALOG IN THE SERVED BYTES AT ALL** (the owner, 2026-11-28): the card is built by ONE
    // function in client/panel.js, and a page that shipped a second drawing of it - a scrim, a card, a title, an
    // action row - is exactly the defect this change deletes. Every name below is one the builder creates.
    for (
      const gone of [
        'id="sheet" class="sheetcover"',
        'id="sheetscrim"',
        'id="sheetcard"',
        'id="sheettitle"',
        'id="sheetloss"',
        'id="sheetactions"',
        'id="provsave"',
        'id="provcancel"',
        'id="piisave"',
        'id="piicancel"',
        'id="sheetcancel"',
        'id="sheetact"',
        "dialogcover",
        "dialogscrim",
        "dialogcard",
      ]
    ) {
      assert(!open.includes(gone), home + " page ships a dialog of its own: " + gone);
    }
  }

  // **THE COUNT, AND IT IS MECHANICAL** (the owner, 2026-11-28: make that card a function, then reuse it rather
  // than writing a second one). The builder exists ONCE in the tree, and no other file that builds a page or a
  // page's script draws a card.
  const files = [
    "../client/panel.js",
    "../shared/settings_view.ts",
    "../shared/web_page_html.ts",
    "../loombot/routes.ts",
    "../loombot/page_assets.ts",
    "../loombot/web.ts",
  ];
  const builders: string[] = [];
  for (const rel of files) {
    const src = await Deno.readTextFile(new URL(rel, import.meta.url));
    if (src.includes("function dialogBuild(")) builders.push(rel);
    if (rel === "../client/panel.js") continue;
    // A QUOTED CLASS is what building or naming one means: a comment that POINTS at the card (the fields' own
    // doc does, to say where their [hidden] line lives) is not a second card.
    for (const word of ["dialogcover", "dialogcard", "dialogscrim", "dialogacts", "dialogtitle"]) {
      assert(!src.includes('"' + word + '"'), rel + " draws a dialog of its own: " + word);
    }
  }
  assertEquals(builders, ["../client/panel.js"], "the card is built in exactly one file");
  // **AND ONE SHELL, ONCE** (2026-12-05): the cover is still written in the builder. The card is not - it is
  // the product's `Block` with the class `dialogcard`, so what is asserted is that the builder names that
  // class once and that `client/row.js` is the only file that draws a `.block`.
  assertEquals(PANEL.split('className = "dialogcover"').length - 1, 1, "one cover, built once");
  assertEquals(PANEL.split('className: "dialogcard"').length - 1, 1, "one card, built once");
  // AND EVERY DESTRUCTIVE PRESS ON THIS PAGE ASKS IN IT (the owner, 2026-11-27): the model's delete, the value's
  // delete, a device's revoke and 'revoke all' had a browser dialog each - "OK" and "Cancel" in the browser's
  // words, over the row it was asking about. What is NOT in scope, and keeps its own `confirm()`: the drawer's
  // 'delete a session' and the app menu's 'close', which are not forms of this page.
  for (
    const gone of [
      "confirm(provDeleteWarning",
      "confirm(devWarningOne",
      "confirm(devWarningAll",
      // **AND THE ROW MENU DELETE** (2026-12-05): it was the last `confirm()` on the page - the browser
      // `Cancel`/`OK` pair over a product that draws every other destructive question in its own card.
      "confirm(deleteWarning",
    ]
  ) {
    assert(!PANEL.includes(gone), "the page still opens a browser dialog: " + gone);
  }
  assert(
    PANEL.includes("dialogConfirm({") && PANEL.includes('title: "delete " + name'),
    "the card is not what asks",
  );
});

Deno.test("the sensitive block: one sentence, a readable box, and nothing that could print a value", () => {
  for (
    const [home, html] of [["the machine's", MACHINE_SETTINGS_PAGE], ["the edge's", SETTINGS_PAGE]]
  ) {
    const open = html.replace(/<!--[\s\S]*?-->/g, " ");
    assert(
      open.includes(
        '<p id="piisaid" class="blocksaid">Some values identify you: a social insurance number, a card number, a passport number. Add one here and it is replaced by [[masked name]] wherever it would otherwise be sent to the model - so the model knows a value is there, but never sees it. A value shorter than 8 characters - 6 when it is not a number - once its spaces, dashes, dots and parentheses are gone is not masked: it is kept for code to use, so anything that prints it sends it to the model in the clear. A word-like value of 6 or more characters is masked wherever it appears - inside a longer word too, and in the instructions loom gives the agent and the files it reads. The transcript now holds [[masked name]] where the value was. Nothing else changes: your work with the model carries on, and the original stays where you keep it.</p>',
      ),
      home + " page does not carry the block's one sentence",
    );
    // **A PLAIN FIELD, NOT A PASSWORD BOX** (the owner, 2026-11-29): a mask defends against a shoulder and it costs a
    // typo in the one field where a typo is silent and permanent, so what is typed here has to be readable back.
    assert(
      open.includes('id="piivalue" class="provfield" type="text"') &&
        open.split('type="password"').length - 1 === 1 &&
        open.includes('id="provkeyvalue" class="provfield" type="password"'),
      home +
        " page's value box is masked, or its one password field is not the key box: the value box has to " +
        "be a field a person can read back, and the key box is the one that is masked",
    );
    assert(open.includes('id="piilist"'), home + " page has no sensitive list");
    assert(open.includes('id="piiadd"'), home + " page has no add form");
    // THE FORM IS NOT A POST TO A PAGE OF ITS OWN: there is no address for it to post to any more (`/pii` is gone),
    // so it carries no method and no action and the client sends the JSON.
    assert(
      !open.includes('action="/pii"') && !open.includes('method="post"'),
      home + " page still posts the value form somewhere",
    );
  }
  // AND THE CLIENT DRAWS ROWS BY TEXT, never by markup: a name is a name and not an element.
  // **THE TITLE IS A TITLE NODE NOW** (2026-12-04): a block's title slot takes a node, so the name is drawn
  // by Title({ size: "row", children: name }) rather than passed as a bare string. What the assertion is for -
  // the row is built from the answer's own fields and never from markup - is unchanged.
  assert(
    PANEL.includes('Title({ size: "row", children: name })') &&
      PANEL.includes('provBit("piishape", shapes[i])'),
    "the client does not draw the sensitive rows from the answer's own fields",
  );
  // **A SHORT VALUE HAS NO SHAPES, SO IT SAYS SO INSTEAD OF DRAWING A MARKER THAT NEVER APPEARS**: a value
  // under the floor (8 for a run of digits, 6 otherwise) is stored and NOT masked (`loom/pii.ts` `formsOf`), so
  // the server answers it with `shapes: []` and the row's whole content is the sentence below.
  assert(
    PANEL.includes("if (shapes.length === 0)") &&
      PANEL.includes('provBit("piishape", "not masked — too short")'),
    "the client draws a [[masked ...]] marker for a value the server masks in nothing",
  );
  assert(
    !/pii[A-Za-z]*\.innerHTML/.test(PANEL),
    "the sensitive list is built by innerHTML somewhere: nothing here may paste markup into the page",
  );
});

Deno.test("the model form: verify is its LAST LINE, under the fields and never in the commit row", () => {
  // THE OWNER'S RULE, AS A CLAIM (2026-11-28), because the browser rig is a manual run and this is the half of it a
  // push gate can hold: `verify` is not a submit, so it is not in the action row, and it is not a header either - the
  // deployed page had it above the first field and he reported it MISSING, which is what an action that reads as a
  // subtitle is. It is the last thing in the fields: the flow reaches it after the last box and before the decision.
  for (
    const [home, html] of [["the machine's", MACHINE_SETTINGS_PAGE], ["the edge's", SETTINGS_PAGE]]
  ) {
    const open = withoutComments(html);
    const start = open.indexOf('<div id="provform"');
    const end = open.indexOf('<form id="piiadd"');
    assert(start > 0 && end > start, home + " page has no model form");
    const form = open.slice(start, end);
    const verify = form.indexOf('id="provverify"');
    assert(verify > 0, home + " model form has no verify action");
    assert(
      verify > form.indexOf('id="provmaxtok"'),
      home +
        " model form draws verify ABOVE the last field: an action there reads as the form's header",
    );
    // **AND ITS ANSWER IS THE LINE RIGHT UNDER IT** (owner, 2026-11-28): the result used to be drawn at the TOP of
    // the card, so a press at the bottom made a sentence appear far above it. The verify row is followed by the
    // answer and then the form ends - nothing else sits between the press and the card's action row.
    assert(
      /<div class="verifyme"><button id="provverify"[^\n]*<\/div>\s*<p id="provcheck"[^>]*><\/p>\s*<\/div>\s*$/
        .test(form),
      home +
        " model form does not END with the verify row and its answer: something else is between them and the card's action row",
    );
  }
});

Deno.test("the traces block is prose lines and ONE row - no fold, and the page draws its mark", () => {
  // **THE SHAPE IS THE CLAIM, BECAUSE THE BROWSER RIG IS NOT IN THIS GATE** (2026-11-28). What stood there: three
  // explanatory paragraphs behind a `<details>`, a checkbox the browser drew - one blue square of user-agent ink
  // on a page whose every other mark is the theme's - and four lines that started lower case. A fold is a FOURTH
  // interaction shape on a page of labels, prose and rows, and it hid the one sentence saying what turning the
  // switch off does NOT do, which is a fact a person needs BEFORE the press.
  // WHAT REPLACED IT: two prose lines, three state lines that are the block's PROSE, and one row whose mark the
  // page draws. The SIZES are `test/browser-test/role_gate.ts`'s claim (its roles 4, 4b, 4c and 4d, and its
  // census); this is the half a push gate can hold.
  const open = withoutComments(MACHINE_SETTINGS_PAGE);
  assertEquals(open.includes("<details"), false, "the traces block has a fold in it again");
  assertEquals(open.includes("settingsabout"), false, "the block's disclosure is back");
  // ONE ROW, AND THE BROWSER DRAWS ITS CHECKBOX (owner, 2026-12-19) - no glyph of ours beside it.
  assertStringIncludes(open, '<label id="consentrow" class="consentrow">');
  assertStringIncludes(open, '<input type="checkbox" id="consentbox"');
  assertEquals(
    open.includes("consentpick"),
    false,
    "the page's own glyph is back beside the checkbox",
  );
  // **A CLASS A COMPONENT EMITS IS A CLASS THE SHEET ANSWERS FOR** - so what is pinned is that the ROW is drawn as a
  // switch row somewhere in the sheet, not that a rule exists under the exact class name (the layout moved to the
  // vocabulary's switch row when the mark became the page's own glyph, 2026-11-27).
  assert(
    /\.consentrow\b|\.switchrow\b/.test(SHEET_TEXT.panel),
    "the traces switch row has no rule in the sheet",
  );
  // AND THE SHEET DOES NOT TOUCH THE CONTROL: no `appearance` of ours, no invisible box, no glyph.
  assertEquals(
    SHEET_TEXT.panel.includes(".consentbox {"),
    false,
    "the checkbox has a rule of its own again",
  );
  assertEquals(SHEET_TEXT.panel.includes(".consentpick {"), false, "the glyph rule is back");
  // **THE SWITCH GIVES ITS TOP PADDING BACK** (6010ac7b, dropped by the merge 8408af1a): without it the traces
  // block steps 24px from its label where every other block steps 12 (settings_page_shots.ts claim 5).
  assertStringIncludes(
    minified(SHEET_TEXT.panel),
    "#settingsconsent.consentrow{margin-top:calc(-1*var(--sp-3));}",
    "the traces block's first row spends a second gap under its label again",
  );
  // AND THE STATE LINES ARE THE BLOCK'S PROSE, not the toggled state line's type: prose is the label's size,
  // `.provnote` is the meta line, and the two being DIFFERENT is what stops one block holding two prose sizes.
  for (const id of ["consentdir", "consentsay", "consentat"]) {
    assertStringIncludes(
      open,
      'id="' + id + '" class="blocksaid"',
      "#" + id + " is not the traces block's prose",
    );
  }
});

Deno.test("the settings page says NOTHING about notifications, in either document", () => {
  for (
    const [home, html] of [["the machine's", MACHINE_SETTINGS_PAGE], ["the edge's", SETTINGS_PAGE]]
  ) {
    const open = html.replace(/<!--[\s\S]*?-->/g, " ").toLowerCase();
    assertEquals(
      open.includes("notification"),
      false,
      home + " page mentions notifications: the account page owns them and this page says nothing",
    );
  }
});

Deno.test("the settings page: the markup is in every document, and both halves are counted", () => {
  const machine = withoutComments(MACHINE_SETTINGS_PAGE).length;
  const edge = withoutComments(SETTINGS_PAGE).length;
  assert(
    machine > edge,
    "the machine's page carries the devices, the traces switch and the daemon pair; the edge's carries none",
  );
  // THE CEILING IS PER HOME and it is markup nobody can take out of the document, which is what it is for: the page is
  // the second of the drawer's two pages, in every document, open or shut.
  assert(
    machine < 9_000,
    "the machine's settings page is in EVERY document at " + machine + " bytes",
  );
  assert(edge < 6_500, "the edge's settings page is in EVERY document at " + edge + " bytes");
});
