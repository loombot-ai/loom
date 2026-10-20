/**
 * THE RELAY CLIENT'S SETTINGS VIEW OPENS, AND THE DOOR IS WHAT OPENS IT (card t20261019-055724-c662).
 *
 * WHAT THIS HOLDS, and each one is a claim the card made rather than a property of the code:
 *
 *   the door       `#provbtn` is pointed at `#settings` in THIS build, so a press is an in-page move and the
 *                  link's own manners (Back, reload, a bookmark, cmd-click) survive. On the LOCAL CLIENT the
 *                  same element keeps `href="/settings"`, which loomd serves - and that is why the change is
 *                  behind `LOOM_SETTINGS_VIEW`: the local bundle must keep NO trace of the view, which
 *                  `tests/loomd_page_assets_test.ts` compares byte for byte.
 *   the view       opens on the fragment, on arrival and on a press, and it ships SHUT.
 *   the way out    `close` and Escape both drop the fragment, and the address is what shuts the view - the
 *                  class is a mirror of it, not a second state that can disagree.
 *
 * WHY A RIG AND NOT A BROWSER: the browser is where the DEPLOYED page is proved (that is the relay lane's
 * own debt, and it was paid on relay.loombot.ai), while this is what a future edit to `client/panel.js` is
 * held to without a network, a lease and a tunnel. The harness is the devices panel rig's, one file over
 * (`tests/loomd_devices_panel_test.ts`): the same fake DOM, the same `new Function`, because PANEL_JS is a
 * string the type checker never compiles.
 */
import { assert, assertEquals } from "@std/assert";
import { clientBundle, withoutExports } from "../tools/page_build.ts";

/** THE PANEL AS THE RELAY BUILD COMPILES IT: the view's branch is IN, and everything else is the same code. */
const PANEL_WITH_VIEW = withoutExports(
  await clientBundle({
    entry: new URL("../client/panel.js", import.meta.url).pathname,
    devOnly: true,
    minify: false,
    defines: { LOOM_SETTINGS_VIEW: "true" },
  }),
);

interface El {
  tag: string;
  className: string;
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
  Object.defineProperty(where, "hash", {
    get: () => where._hash,
    set: (v: string) => {
      if (where._hash === v) return;
      where._hash = v;
      fire("hashchange");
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
      PANEL_WITH_VIEW,
    );
    make2(
      document,
      1280,
      (url: string) => {
        asked.push(url);
        // A REQUEST THAT NEVER ANSWERS: this file is about the view's own state, and a rig whose fetches
        // resolve would be asserting the provider section's drawing as well - which
        // `tests/loomd_provider_page_test.ts` already does, on the page that section was written for.
        return new Promise(() => {});
      },
      where,
      () => true,
      () => 0,
      { getItem: () => null, setItem: () => {}, removeItem: () => {} },
      (name: string, fn: () => void) => {
        (onWindow[name] ??= []).push(fn);
      },
    );
  };
  return { document, byId, where, run, fire, onDoc, asked };
}

const viewClass = (r: ReturnType<typeof rig>) => r.byId.get("settingsview")!.className;

Deno.test("the relay client's settings view: shut at rest, and the door is a fragment", () => {
  const r = rig("");
  r.run();
  assertEquals(viewClass(r), "viewscrim shut", "the view must ship shut");
  assertEquals(
    r.byId.get("provbtn")!.getAttribute("href"),
    "#settings",
    "the door does not point at this page's own view",
  );
});

Deno.test("the relay client's settings view: it opens on the fragment and shuts with the address", () => {
  const r = rig("");
  r.run();
  // A PRESS: the anchor's own fragment move, which the browser makes - no handler of ours.
  r.where.hash = "#settings";
  assertEquals(viewClass(r), "viewscrim", "the fragment did not open the view");
  // AND `close` IS THE ADDRESS TOO: the press drops the fragment, the browser fires the event, the view
  // shuts. Nothing here sets a class by hand.
  r.byId.get("viewclose")!.onclick!();
  assertEquals(r.where.hash, "", "close does not drop the fragment");
  assertEquals(viewClass(r), "viewscrim shut", "the view is still open after close");
});

Deno.test("the relay client's settings view: a page that ARRIVES on the fragment opens it", () => {
  const r = rig("#settings");
  r.run();
  assertEquals(viewClass(r), "viewscrim", "a pasted #settings link did not open the view");
});

Deno.test("the relay client's settings view: Escape is the same move as close", () => {
  const r = rig("#settings");
  r.run();
  assertEquals(viewClass(r), "viewscrim");
  const keydown = r.onDoc["keydown"];
  assert(keydown && keydown.length > 0, "the panel registered no Escape handler at all");
  for (const fn of keydown) fn({ key: "Escape" });
  assertEquals(r.where.hash, "", "Escape did not drop the fragment");
  assertEquals(viewClass(r), "viewscrim shut", "Escape left the view open");
});

Deno.test("the relay client's settings view: the settings ADDRESS opens it, and close there is a move", () => {
  const r = rig("", "/settings");
  r.run();
  // THE ADDRESS IS THE STATE, and this home now serves one (card t20261020-020225-e8ee). A person who pasted,
  // bookmarked or was sent `/settings` must land on the SETTINGS PLACE: a settings address that opened the app
  // with the settings shut would be the one way serving it could be worse than the 404 it replaced.
  assertEquals(viewClass(r), "viewscrim", "the settings address did not open the view");
  // AND CLOSING THERE IS A MOVE AND NOT A FRAGMENT DROPPED, because there is no fragment: the app's own
  // address is the way out, and a `close` that only shut the card would leave a settings address showing the
  // app. `/client/` is this same document at its other address.
  r.byId.get("viewclose")!.onclick!();
  assertEquals(r.where.href, "/client/", "close on the settings address did not go to the app");
});

Deno.test("the relay client's settings view: nothing is said about a machine this page has not read", () => {
  const r = rig("");
  r.run();
  // **THE SLOT IS NOT LOOMD'S SENTENCE.** On loomd this paragraph is written from the state the server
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
    "loomd's sentence is in the relay client's bytes: " + slot,
  );
  // AND THE DOOR'S LABEL IS THE SAME FACT ON EVERY PAGE. The markup draws 'add model' - the words for a
  // machine with nothing configured - and this page has not read the machine.
  assertEquals(
    r.byId.get("provbtn")!.textContent,
    "model: not read",
    "the door claims a state this page has not read",
  );
});
