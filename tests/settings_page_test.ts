/**
 * THE SETTINGS PAGE: ONE PAGE INSIDE THE DRAWER, AND TWO LABELLED BLOCKS (the owner, 2026-11-24).
 *
 * WHAT THIS FILE WAS. It was `settings_sheet_test.ts`, and its subject was a SHEET: `#settingsview`, a
 * `viewscrim` fixed over the whole document, with its own header, its own `close`, and a top level of rows that
 * each went somewhere. The owner used it and called it a mess, so the sheet is DELETED - not redirected, not kept
 * for compatibility - and what replaces it is the drawer's second page. The questions below are the same kind of
 * question with a different answer, which is why so much of the harness survived the rewrite.
 *
 * WHAT IT HOLDS, each one a claim rather than a property of the code:
 *
 *   one page        `#settingspage` is a SIBLING of the drawer's own page (`#panelroot`) inside `#panel`, so
 *                   showing it hides the other and nothing is drawn over anything. It ships hidden.
 *   one way back    `#settingsback` - `‹ sessions`, the same glyph every time - swaps the pages and moves the
 *                   address by a PUSH and never by a write to `hash` (a fragment navigation, which scrolls the
 *                   document to the top - measured, card t20261024-110104-aa28).
 *   no close        there is no close control anywhere in the page: leaving the drawer is the scrim or a swipe.
 *   no second level two blocks with SMALL labels (`model`, `sensitive info`), a rule under each, and nothing
 *                   behind `advanced` or `more`. Nothing inside a block is a big heading.
 *   the value       a value is never shown again; the form's box is `type="password"`, and the rows are drawn from
 *                   a list of names, markers and `#` shapes that has no field a literal could arrive in.
 *   what it costs   the markup is in every document whether the page is open or not, so the numbers are here
 *                   rather than in a comment somebody can drift from.
 *
 * WHY A RIG AND NOT A BROWSER: a browser is where the deployed page is proved (test/browser-test/
 * settings_page_shots.ts), while this is what a future edit to `client/panel.js` is held to without a network. The
 * harness is the devices panel rig's, one file over (`tests/loombot_devices_panel_test.ts`): the same fake DOM, the
 * same `new Function`, because PANEL_JS is a string the type checker never compiles.
 */
import { assert, assertEquals } from "@std/assert";
import { clientBundle, withoutComments, withoutExports } from "../tools/page_build.ts";
import { MACHINE_SETTINGS_PAGE, SETTINGS_PAGE } from "../shared/settings_view.ts";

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
      "settingspage",
      "settingsback",
      "panelroot",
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
  // THE DRAWER'S TWO PAGES: the settings page ships hidden and the drawer's own page is what shows.
  byId.get("settingspage")!.hidden = true;
  byId.get("panelroot")!.hidden = false;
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
const rootShown = (r: ReturnType<typeof rig>) => r.byId.get("panelroot")!.hidden !== true;

Deno.test("the settings page: it ships closed, and the door is a fragment", () => {
  const r = rig("");
  r.run();
  assertEquals(pageShown(r), false, "the settings page must ship hidden");
  assertEquals(rootShown(r), true, "the drawer's own page is what a page arrives showing");
  assertEquals(
    r.byId.get("provbtn")!.getAttribute("href"),
    "#settings",
    "the door does not point at this page's own place",
  );
});

Deno.test("the settings page: the fragment opens it inside the drawer, and the back control swaps back", () => {
  const r = rig("");
  r.run();
  // A PRESS: the anchor's own fragment move, which the browser makes - no handler of ours.
  r.where.hash = "#settings";
  assertEquals(pageShown(r), true, "the fragment did not show the settings page");
  assertEquals(
    rootShown(r),
    false,
    "the drawer's own page is still showing under the settings page",
  );
  // AND THE PRESS MARKS THE DOOR, which is `closesDrawer`'s own act - this rig has no click walk, so the mark is set
  // the way that handler leaves it. What the back control owes is the mark's reverse: measured in a real browser
  // (card t20261024-110104-aa28), the mark stayed on after a close - dim, opacity .55, pointer-events:none - and the
  // door read as a dead button from then on.
  r.byId.get("provbtn")!.className = "open current";
  const writes = r.hashWrites();
  r.byId.get("settingsback")!.onclick!();
  assertEquals(pageShown(r), false, "`‹ sessions` left the settings page showing");
  assertEquals(rootShown(r), true, "`‹ sessions` did not bring the drawer's own page back");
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
  assertEquals(rootShown(r), false);
});

Deno.test("the settings page: the settings ADDRESS shows it, and the back control leaves the address", () => {
  const r = rig("", "/settings");
  r.run();
  // THE ADDRESS IS THE STATE, and both homes serve one. A person who pasted, bookmarked or was sent `/settings` must
  // land on the settings place: a settings address that opened the app with the settings shut would be the one way
  // serving it could be worse than a 404.
  assertEquals(pageShown(r), true, "the settings address did not show the page");
  r.byId.get("settingsback")!.onclick!();
  assertEquals(
    pageShown(r),
    false,
    "the back control left the settings page showing on a settings address",
  );
  assertEquals(r.loads(), 0, "leaving a settings address loaded a document");
  assertEquals(r.where.pathname, "/", "the address did not leave the settings place");
});

Deno.test("the settings page: Escape belongs to the drawer, and it moves no address", () => {
  const r = rig("#settings");
  r.run();
  // THE DRAWER IS OPEN, which is what a page arrives with the settings page showing (`settingsShow` opens it).
  r.document.body.dataset.drawer = "open";
  assertEquals(pageShown(r), true);
  const keydown = r.onDoc["keydown"];
  assert(keydown && keydown.length > 0, "the panel registered no Escape handler at all");
  const writes = r.hashWrites();
  for (const fn of keydown) fn({ key: "Escape" });
  assertEquals(r.hashWrites(), writes, "Escape wrote the fragment");
  assertEquals(r.loads(), 0, "Escape loaded a document");
  // THE DRAWER SHUTS AND THE PAGE KEEPS ITS PLACE: the settings page is INSIDE the drawer, so it is not a layer of
  // its own on the Escape stack, and a second Escape is not needed to leave it.
  assertEquals(r.document.body.dataset.drawer, "closed", "Escape did not close the drawer");
  assertEquals(
    pageShown(r),
    true,
    "Escape shut the settings page instead of the drawer it lives in",
  );
});

Deno.test("the settings page: ONE back control, and no close control anywhere", () => {
  for (
    const [home, html] of [["the machine's", MACHINE_SETTINGS_PAGE], ["the edge's", SETTINGS_PAGE]]
  ) {
    const open = html.replace(/<!--[\s\S]*?-->/g, " ");
    assertEquals(
      (open.match(/id="settingsback"/g) || []).length,
      1,
      home + " page does not carry exactly one back control",
    );
    // THE GLYPH IS IN THE SERVED BYTES, drawn as the same character on every press: the owner asked for `‹ sessions`
    // and one glyph, so a build that spelled it with an icon, another word or nothing is the failure this holds.
    assert(
      open.includes("&#8249; sessions") || open.includes("‹ sessions"),
      home + " page's back control does not read `‹ sessions`",
    );
    for (const gone of ["viewclose", "settingsnav", "settingsrow", ">close<"]) {
      assertEquals(
        open.includes(gone),
        false,
        home + " page still carries " + gone +
          ": the close and the sheet's rows are DELETED, not kept",
      );
    }
  }
});

Deno.test("the settings page: two small labelled blocks, each label above its rule", () => {
  for (
    const [home, html] of [["the machine's", MACHINE_SETTINGS_PAGE], ["the edge's", SETTINGS_PAGE]]
  ) {
    const open = html.replace(/<!--[\s\S]*?-->/g, " ");
    for (const label of ["model", "sensitive info"]) {
      const at = open.indexOf('<p class="blocklab">' + label + "</p>");
      assert(at > 0, home + " page has no `" + label + "` block label");
      const rule = open.indexOf('<hr class="blockrule">', at);
      assert(rule > at, home + " page's `" + label + "` label is not followed by its rule");
      // AND THE BLOCK'S BODY IS UNDER THE RULE, not inside another screen: the block's own content is the next
      // thing in the document, and nothing on this page hides a block's body behind a press.
      const body = open.slice(rule, open.indexOf("</section>", rule));
      assert(body.length > 40, home + " page's `" + label + "` block has nothing under its rule");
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

Deno.test("the model block: the rows are the list, the add row is a row, and there is no second list heading", () => {
  for (
    const [home, html] of [["the machine's", MACHINE_SETTINGS_PAGE], ["the edge's", SETTINGS_PAGE]]
  ) {
    const open = html.replace(/<!--[\s\S]*?-->/g, " ");
    assert(
      open.includes('<div id="provlist" class="modellist"></div>'),
      home + " page has no model list",
    );
    // THE ADD ROW wears the row's own class: `add a model` is the last row of the list rather than a button under it,
    // which is what makes "a row says one fact" true of the whole block.
    assert(
      open.includes(
        '<button id="provadd" class="modelrow modeladd" type="button">add a model</button>',
      ),
      home + " page's `add a model` is not a row",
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

Deno.test("the sensitive block: one sentence, a masked box, and nothing that could print a value", () => {
  for (
    const [home, html] of [["the machine's", MACHINE_SETTINGS_PAGE], ["the edge's", SETTINGS_PAGE]]
  ) {
    const open = html.replace(/<!--[\s\S]*?-->/g, " ");
    assert(
      open.includes(
        '<p id="piisaid" class="blocksaid">These leave your machine as [[masked sin]] instead of themselves.</p>',
      ),
      home + " page does not carry the block's one sentence",
    );
    assert(
      open.includes('id="piivalue" class="provfield" type="password"'),
      home + " page's value box is not a password field",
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
  assert(
    PANEL.includes('provBit("piiname", name)') && PANEL.includes('provBit("piishape", shapes[i])'),
    "the client does not draw the sensitive rows from the answer's own fields",
  );
  assert(
    !/pii[A-Za-z]*\.innerHTML/.test(PANEL),
    "the sensitive list is built by innerHTML somewhere: nothing here may paste markup into the page",
  );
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
