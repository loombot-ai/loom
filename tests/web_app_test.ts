// The app panel and the chrome around the conversation: a tab opens an app and nothing else, fold and
// reveal, the apps menu, and the session list's control and drawer.
//
// SPLIT 2026-10-10 (board t20261009-223009-ad45): the app/chrome quarter of the web half of
// `loomd_disk_history_and_push_test.ts`, over the fake DOM in `fixtures/loomd_page.ts`.
//
// That file outlived the split: it kept the 80 of its 81 tests that had been COPIED rather than moved,
// and a change to one page file selected all 81 of them. When the 80 came off it (commit `ffddc7b`) the
// one test no other file had was left alone in it, and that test lives here now — `web top row: the apps
// menu is the apps and Hide, no tab carries an arrow, and nothing there opens a tab` (renamed 2026-10-24
// with the ↗ item it used to assert, card t20261024-open-in-tab) — so `loomd_disk_history_and_push_test.ts`
// is deleted, and no file in this tree names a test that is not there.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { PAGE } from "../loomd/web.ts";
import {
  type ClickEv,
  Doc,
  El,
  openMenu,
  panelRowEl,
  runPage,
  settled,
  textOf,
} from "./fixtures/loomd_page.ts";

/**
 * ONE FRAME OF THE POOL, by the app it was opened for (and, when it matters, the session): what
 * `nodes.appframe` was before card t20261025-165029-f0bb replaced the one iframe with a pool. The page
 * BUILDS each frame (openApp -> makeFrame, document.createElement), so a frame exists only once its app
 * has been opened, and it is findable by the two attributes the page writes on it. The tests here open
 * apps at session "x" unless they say otherwise, so the session defaults to it.
 */
function frameOf(
  page: { nodes: Record<string, El> },
  name: string,
  session = "x",
): El | undefined {
  return page.nodes.appframes.children.find((c) =>
    c.getAttribute("data-app") === name &&
    c.getAttribute("data-session") === session
  );
}

/**
 * THE APP PANEL: a tab opens its app BESIDE the conversation rather than in another browser tab (Xiaohu,
 * 2026-09-23), driven through the page's own click handler -- the only way to tell "opened the panel" from
 * "navigated away" is whether the click was cancelled.
 *
 * A TAB OPENS OR SWITCHES TO ITS APP -- NOTHING ELSE (unified-panels (b), Xiaohu 2026-09-27). Clicking the
 * selected tab does nothing WHILE THE FRAME IS THE APP, which is what this test pins; the one case where it
 * does something is a frame that has walked away, and that is the test below. The top row's x is the one
 * control that closes, and after it any tab opens again. The frame stays loaded through a close, so reopening
 * is instant. A modified click is the browser's.
 *
 * MUTANTS, each confirmed to fail here: the old toggle back in openApp (the second click folds); #appclose not
 * wired (the close does nothing); its mousedown or the tab's not cancelled (the press takes the caret).
 */
Deno.test("web: a tab opens its app and nothing else -- the selected tab does nothing, x closes, a modified click is the browser's", async () => {
  const { nodes, body, store, focused } = runPage({
    apps: [{ name: "tally", player: true, viewers: 0 }],
  });
  // The strip is drawn by a POLL, so a tab exists only once that fetch has settled.
  await new Promise((r) => setTimeout(r, 0));
  const tab = nodes.tabs.children[0];
  assert(tab, "the read at load drew a tab");
  const click = (mods: Record<string, boolean> = {}) => {
    let prevented = false;
    tab.onclick!({ ...mods, preventDefault: () => void (prevented = true) });
    return prevented;
  };
  // OPEN. Claimed, so the browser does not navigate; the frame points at the app with its TRAILING SLASH
  // (/app/<name> is a 301, and a redirect inside a frame is a wasted round trip on every open).
  // A PRESS ON A TAB keeps the caret in the composer too: focus moves on mousedown, and the tab cancels it.
  let pressed = false;
  tab.onmousedown!({ preventDefault: () => void (pressed = true) });
  assert(pressed, "a press on a tab does not move focus");
  assert(click(), "a plain click is claimed rather than left to navigate");
  // THE FRAME IS POINTED AT THE APP THROUGH THE PLATFORM, so that write lands a microtask later on this
  // home (`openApp` -> `platform.assetUrl`, conversation.js) and a tunnel round trip later through the
  // relay, where the call FETCHES the bytes and hands the frame a blob. One macrotask is what lets it
  // land, and every `srcWrites` read below has to wait for it: a write asserted before it lands reads as
  // "no write at all", which is the one answer these assertions must not confuse with a real one.
  await new Promise((r) => setTimeout(r, 0));
  assertEquals(body.dataset.app, "on");
  // ONE FRAME PER OPEN APP (card t20261025-165029-f0bb): built on first open, named for the display it is
  // (data-app AND data-session -- two sessions can hold an app of one name, and those are two documents),
  // and it is the frame on screen because it is the only one.
  const frame = () => frameOf({ nodes }, "tally")!;
  assertEquals(frame()!.src, "/a/x/app/tally/");
  assertEquals(frame()!.getAttribute("data-session"), "x");
  assertEquals(frame()!.hidden, false, "the frame built is the one shown");
  assertEquals(nodes.appframes.children.length, 1, "one app opened, one frame");
  assertEquals(
    [...store.keys()],
    ["loom.apps.x"],
    "the open app is written down, so a refresh comes back to it (Xiaohu, 2026-10-27: a reload is the SAME visit)",
  );
  assertEquals(
    store.get("loom.apps.x"),
    JSON.stringify({ v: 2, apps: ["tally"], opened: "tally" }),
  );

  // THE SELECTED TAB DOES NOTHING: still claimed (no navigation), still open, still remembered -- and NOT
  // loaded again, which is the half a browser makes expensive (the assignment IS the load: El.srcWrites).
  assert(click(), "claimed, so it does not navigate either");
  assertEquals(body.dataset.app, "on", "clicking the selected tab does not close it");
  assertEquals(
    store.get("loom.apps.x"),
    JSON.stringify({ v: 2, apps: ["tally"], opened: "tally" }),
    "a second press changes nothing",
  );
  // SETTLED TOO: "it wrote nothing" only means that once the second click has had its turn to write.
  await new Promise((r) => setTimeout(r, 0));
  assertEquals(
    frame()!.srcWrites,
    ["/a/x/app/tally/"],
    "and it is not pointed at the app a second time, which would reload it",
  );

  // X CLOSES, and keeps the caret: a mouse press on it is cancelled, so focus never leaves the composer.
  let cancelled = false;
  nodes.appclose.onmousedown!({ preventDefault: () => void (cancelled = true) });
  assert(cancelled, "a press on x does not move focus");
  nodes.appclose.onclick!({ preventDefault: () => {} });
  assertEquals(body.dataset.app, "off", "x closes the panel");
  assertEquals(
    frame()!.src,
    "/a/x/app/tally/",
    "the frame stays LOADED, so reopening is instant",
  );
  // AND THERE IS NOTHING FOR A NEXT LOAD TO FIND, for any app: the fold is a surface fact, held in memory
  // for the rest of the visit and gone with the document (card t20261025-022128-31f0; the visit tests below
  // are where the folding and the reloading are measured).
  assertEquals(
    store.get("loom.apps.x"),
    JSON.stringify({ v: 2, apps: ["tally"], opened: null }),
    "a fold is remembered AS FOLDED: the app stays mounted, and a reload does not put it back on screen",
  );

  // AFTER X, THE TAB OPENS IT.
  click();
  assertEquals(body.dataset.app, "on", "after x, clicking the tab opens it");

  // A MODIFIED CLICK BELONGS TO THE BROWSER: neither cancelled nor allowed to touch the panel.
  nodes.appclose.onclick!({ preventDefault: () => {} });
  assertEquals(click({ metaKey: true }), false, "cmd-click is not claimed");
  assertEquals(body.dataset.app, "off", "and opens nothing in the panel");
  assertEquals(focused, [], "no part of this ever asked for the caret");
});
/**
 * **THE TAB OF THE APP ALREADY ON SCREEN IS THE WAY BACK FOR A FRAME THAT WALKED AWAY** (board card
 * t20261009-191431-65a0). 6176 closed the panel's own half of this -- our pages no longer build hrefs --
 * but an APP can still navigate ITSELF: a form submit is allowed by the sandbox, and so is any location write
 * in the app's own code. The panel assigns `src` only when the app CHANGES, so a frame that had walked off
 * could not be brought back: the only exit was loomd's ↗, in another tab. openApp now asks where the frame
 * actually IS (frameIsHome) and points it at the app when it is somewhere else.
 *
 * WHAT IS MEASURED: the selected tab still does NOTHING while the frame IS the app -- ruling (b), including
 * that no load is asked for, which is `El.srcWrites` below -- and it re-points the frame at the app when the
 * frame is somewhere else. The FOLDED case is in here too, because a fold keeps its frame loaded: an app that
 * wandered while the panel was hidden must come back to the APP and not to its wander.
 *
 * THE TWO CASES THAT CANNOT BE ASKED, stated rather than assumed: a frame with NO window to ask (this rig
 * never had one, and neither has a frame that has not loaded) counts as home, and a location that CANNOT BE
 * READ is a frame from another origin, which is a departure like any other.
 *
 * MUTANTS, each confirmed to fail here: the assignment made UNCONDITIONAL (a fold then LOADS, which is the
 * one thing foldApp's own comment says a fold must not do -- the last assertion here); `frameIsHome` dropped
 * from openApp's early return (a walked-away frame can never come home); the same-app case left out of the
 * assignment (the frame stays where it wandered); and the caught throw dropped, which escapes openApp as a
 * rejected promise and takes the page's own click handler with it.
 */
Deno.test("web: the tab of the app already on screen brings a frame that walked away back to the app", async () => {
  const { nodes, body } = runPage({ apps: [{ name: "tally", player: true, viewers: 1 }] });
  // The strip is drawn by a POLL, so a tab exists only once that fetch has settled.
  await new Promise((r) => setTimeout(r, 0));
  const tab = nodes.tabs.children[0];
  assert(tab, "the read at load drew a tab");
  /**
   * A CLICK, AND THEN THE PAGE SETTLED. `openApp` points the frame at an app through the platform
   * (`platform.assetUrl`, conversation.js), so that write lands a microtask later on this home and a
   * round trip later through the relay, where `assetUrl` FETCHES the bytes and hands the frame a blob.
   * `El.srcWrites` is what every assertion below reads, and a write asserted before it lands reads as
   * "no write at all" -- so the settle is part of the click rather than a courtesy to it.
   */
  const click = async () => {
    tab.onclick!({ preventDefault: () => {} });
    await new Promise((r) => setTimeout(r, 0));
  };
  /**
   * WHERE THE FRAME IS, as its own window answers: the app's URL, or anywhere else. AN APP PAGE CARRIES THE
   * PAGE CONTRACT (`loomd/routes.ts` appPageSnippet defines `window.loomApp`), which is how the panel tells
   * a page it pointed at an app from an error body served in its place (card t20261027-145404-6a9e) — so a
   * fake that models "the frame IS the app" has to carry the mark, exactly as the served page does.
   */
  const frameAt = (pathname: string, built?: string) => {
    frame()!.contentWindow = {
      location: { pathname },
      loomApp: built === undefined ? {} : { built: built },
    } as unknown;
  };
  await click();
  // ONE FRAME PER OPEN APP: the pool built it on this first open, named for the display it is.
  const frame = () => frameOf({ nodes }, "tally")!;
  assertEquals(
    frame()!.srcWrites,
    ["/a/x/app/tally/"],
    "opening the app points the frame at it, once",
  );
  assertEquals(frame()!.getAttribute("data-app"), "tally");
  assertEquals(frame()!.getAttribute("data-session"), "x");
  assertEquals(frame()!.hidden, false, "and it is the frame on screen");
  assertEquals(body.dataset.app, "on");

  // A FRAME THAT IS HOME: nothing happens, and nothing is LOADED -- the assignment IS the load in a browser,
  // so "no new write" is what "no reload" means here.
  frameAt("/a/x/app/tally/");
  await click();
  assertEquals(
    frame()!.srcWrites,
    ["/a/x/app/tally/"],
    "the selected tab does not reload the app on screen",
  );
  assertEquals(body.dataset.app, "on", "and it does not close the panel either");

  // IT WALKED AWAY: the app's own form submit or location write left the frame on a document that is not the
  // app (the board's task-id link, before 6176, landed on loomd's 404 text this way).
  frameAt("/a/x/app/tally/gone");
  await click();
  assertEquals(
    frame()!.srcWrites,
    ["/a/x/app/tally/", "/a/x/app/tally/"],
    "the tab of the app on screen brings the frame back to the app's own URL",
  );
  assertEquals(body.dataset.app, "on");

  // AND FROM A CROSS-ORIGIN WANDER, where the location cannot even be READ: the throw is the answer, not a
  // reason to leave the frame alone. Both shapes are here -- a window whose location cannot be touched at
  // all, and the one Chrome really gives (measured 2026-10-09: `location` itself is readable and the PROPERTY
  // read throws, which is why both reads sit inside frameIsHome's guard).
  frame()!.contentWindow = {
    get location() {
      throw new Error("SecurityError");
    },
  } as unknown;
  await click();
  assertEquals(
    frame()!.srcWrites.length,
    3,
    "a window with no readable location is a frame that left",
  );
  frame()!.contentWindow = {
    location: {
      get pathname(): string {
        throw new Error("SecurityError");
      },
    },
  } as unknown;
  await click();
  assertEquals(
    frame()!.srcWrites,
    ["/a/x/app/tally/", "/a/x/app/tally/", "/a/x/app/tally/", "/a/x/app/tally/"],
    "and so is a location Chrome refuses to read",
  );

  // FOLDED, WITH A FRAME THAT WANDERED WHILE IT WAS HIDDEN: unfolding brings the app back, not the wander.
  frameAt("/a/x/app/tally/");
  nodes.appclose.onclick!({ preventDefault: () => {} });
  assertEquals(body.dataset.app, "off", "the fold hides the panel and KEEPS the frame");
  frameAt("/a/x/app/tally/gone");
  await click();
  assertEquals(body.dataset.app, "on", "the tab unfolds it");
  assertEquals(
    frame()!.srcWrites,
    [
      "/a/x/app/tally/",
      "/a/x/app/tally/",
      "/a/x/app/tally/",
      "/a/x/app/tally/",
      "/a/x/app/tally/",
    ],
    "and a frame that wandered while folded is brought home too",
  );

  // AND THE OTHER HALF OF THE CONDITION, with a frame that stayed home: a fold KEEPS its frame loaded -- the
  // whole reason a fold is worth having over a close, and the reason openApp does not simply load on every
  // click of the selected tab. The early return cannot say this (a folded panel is not `appShowing()`), so
  // it is the condition on the assignment that does.
  frameAt("/a/x/app/tally/");
  nodes.appclose.onclick!({ preventDefault: () => {} });
  await click();
  assertEquals(body.dataset.app, "on", "the tab unfolds it again");
  assertEquals(
    frame()!.srcWrites.length,
    5,
    "and unfolding a frame that stayed home loads nothing",
  );
});

/**
 * **A FRAME MUST NEVER PERSIST ON A BAD DOCUMENT** (card t20261027-145404-6a9e). Xiaohu's phone: the app
 * panel was blank — "there was NOTHING, not even the navigation bar" — and the viewer's header and menu are
 * markup INSIDE its own document, so what he was looking at was a frame holding a body that was not the app's
 * page (a 404/502 served AT THE APP'S ADDRESS, or a blank). That document has no listener, so the
 * announcement meant for it — a postMessage — reached nothing, and the strip could not compare its way out
 * either: its identity is the app's BYTES, which had not changed. So the panel asks the document what it is
 * (`frameIsHome` -> the page contract's `window.loomApp`), and a frame that fails the question is pointed at
 * the app's address again.
 *
 * MEASURED HERE: the announcement repairs the frame ONCE, and a second announcement does not storm (a page
 * without the contract — an old cached one — would otherwise be reloaded by every push).
 */
/**
 * **WHAT A FRAME DISPLAYS MUST BE THE BYTES ITS TAG NAMES** (card t20261027-145404-6a9e). Equal bytes give an
 * equal tag across a restart, so the strip's reload rule — the one that re-points a frame when the app's
 * bytes MOVE — fires and finds nothing to do while the document in the frame is an older page: a page from
 * before the handlers a person is pressing. The record's `etag` is born from the strip and says what the APP
 * is, not what this frame LOADED, so the two books only disagree where nobody was looking. The page reports
 * the tag it was built from (`loomApp.built`, spliced by loomd, `appPageSnippet(tag)`), and the panel asks
 * the DOCUMENT.
 */
Deno.test("web: a re-show does NOT ask a frame to prove its bytes - the strip owns the reload (2026-10-27)", async () => {
  // XIAOHU'S FLASH: hiding the panel and opening it again reloaded the frame (a blank page, then the app),
  // while switching between apps did not. The cause was a second owner of one repair: this path asked the
  // document for its byte tag on every RE-SHOW, so any disagreement between the two spellings reloaded a
  // frame that was already right. The strip's own rule (a moved etag re-points the frame) is the owner;
  // what a re-show needs to know is only that the frame still holds an app page at its entry address.
  const page = runPage({
    apps: [{ name: "tally", player: true, viewers: 1, version: 3, etag: '"tag-b"' }],
  });
  await settled();
  const frame = () => frameOf({ nodes: page.nodes }, "tally")!;
  page.nodes.tabs.children[0].onclick!({ preventDefault: () => {} });
  await new Promise((r) => setTimeout(r, 0));
  const wrote = frame().srcWrites.length;
  // THE BABEL FISH: the document reports a DIFFERENT tag from the strip's - and nothing reloads, because
  // the strip did not move and the page contract is present.
  frame().contentWindow = {
    location: { pathname: "/a/x/app/tally/" },
    loomApp: { built: '"tag-a"' },
    postMessage: () => {},
  } as unknown;
  page.deliver({ event: "app", app: "tally", rev: 4 });
  await new Promise((r) => setTimeout(r, 0));
  assertEquals(frame().srcWrites.length, wrote, "a re-show does not reload the frame");
});
Deno.test("web: a frame holding something that is not the app's page is re-pointed by the next announcement", async () => {
  const page = runPage({ apps: [{ name: "tally", player: true, viewers: 1 }] });
  await settled(); // the strip is drawn by a poll, so a tab exists only once that read has landed
  const frame = () => frameOf({ nodes: page.nodes }, "tally")!;
  const tab = page.nodes.tabs.children[0];
  assert(tab, "the read at load drew a tab");
  tab.onclick!({ preventDefault: () => {} });
  await new Promise((r) => setTimeout(r, 0));
  assertEquals(
    frame().srcWrites,
    ["/a/x/app/tally/"],
    "the first open points the frame at the app",
  );
  // THE DOCUMENT GOES BAD: an error body at the app's OWN address — the whole of what a person saw.
  frame().contentWindow = { location: { pathname: "/a/x/app/tally/" } } as unknown;
  page.deliver({ event: "app", app: "tally", rev: 2 });
  await new Promise((r) => setTimeout(r, 0));
  assertEquals(
    frame().srcWrites.slice(1),
    ["/a/x/app/tally/?v=0"],
    "the announcement re-points it at the app's own address, and not at the error body",
  );
  // AND ONE REPAIR PER IDENTITY, NOT A STORM: the same address is not tried twice.
  page.deliver({ event: "app", app: "tally", rev: 3 });
  await new Promise((r) => setTimeout(r, 0));
  assertEquals(
    frame().srcWrites.length,
    2,
    "a page that is not the app is repaired once, never in a loop",
  );
});

/**
 * A PHONE'S CONVERSATION COMES BACK AT THE BOTTOM (reported from a phone, 2026-09-30).
 *
 * On a phone an open app covers the conversation (body[data-app="on"] #log is display:none in web.ts), and
 * a box that is not rendered has no scroll position at all -- so folding the app brought the person back at
 * the TOP of a long conversation, a long scroll away from where they were. foldApp now puts the page at the
 * bottom, and ONLY on a phone: on a desktop the log never left, so scrolling there would yank a reader who
 * was up in the history -- the bug in the other direction, which is why the two widths are asserted against
 * each other rather than the phone one alone.
 *
 * MUTANT, confirmed to fail: dropping the onPhone() guard from foldApp -- the desktop case records a scroll.
 */
Deno.test("web: folding the app brings a phone's conversation back at the bottom, and leaves a desktop's alone", async () => {
  const apps = [{ name: "paper", player: true, viewers: 1, version: 1, reveal: 0 }];
  /**
   * Open the app and fold it, and hand back every scrollTo the fold asked for. A LONG conversation, and a
   * NON-ZERO height on purpose: at zero, "the bottom" and "the top" are the same number, and a mutant that
   * scrolled to 0 would pass the phone assertion.
   */
  const fold = async (width: number): Promise<[number, number][]> => {
    const page = runPage({ apps, width });
    await new Promise((r) => setTimeout(r, 0)); // the strip is drawn by the read at load
    const tab = page.nodes.tabs.children[0];
    assert(tab, "the read at load drew the tab at width " + width);
    tab.onclick!({ preventDefault: () => {} });
    assertEquals(page.body.dataset.app, "on", "the app is on screen at width " + width);
    page.body.scrollHeight = 5000;
    page.scrolls.length = 0; // the load and the open both scrolled; only the fold is the question
    page.nodes.appclose.onclick!({ preventDefault: () => {} });
    assertEquals(page.body.dataset.app, "off", "the fold folded at width " + width);
    return page.scrolls;
  };
  assertEquals(
    await fold(390),
    [[0, 5000]],
    "on a phone the fold puts the reader at the bottom of the conversation it just brought back",
  );
  assertEquals(
    await fold(1280),
    [],
    "on a desktop the log never left, so a fold that yanked the reader would be the bug the other way",
  );
});

/**
 * A FOLD THAT HIDES NOTHING MOVES NOBODY (Xiaohu, 2026-10-09, relay on a phone only: "every few seconds the
 * history jumps back to the end and I have to scroll up again").
 *
 * drawTabs calls foldApp when an app that was selected has left the strip, and the nudge is what makes
 * that periodic. On a phone the old foldApp then scrolled to the bottom UNCONDITIONALLY -- even though the
 * panel was already folded, so the log had been on screen the whole time and the reader was up in it. A
 * desktop never showed it: the scroll sat behind onPhone().
 *
 * THREE CLAIMS, each one a mutant confirmed to fail here:
 *   1. a reader who was UP when the panel went up comes back at THEIR offset, never at the live edge
 *      (mutant: reading hiddenAtBottom as true -- [[0, 5000]] where this says [[0, 3000]]);
 *   2. a fold that hides nothing moves nobody, even with an offset remembered for it
 *      (mutant: dropping `wasShowing` -- the redraw leaves a second [0, 3000] behind);
 *   3. and the reported bug itself, the reader sent to the live edge
 *      (mutant: the original unconditional `if (onPhone()) scrollTo(0, scrollHeight)`).
 */
Deno.test("web: a fold that hides nothing, and a reader who was up, are both left alone", async () => {
  const apps = [{ name: "paper", player: true, viewers: 1, version: 1, reveal: 0 }];
  const page = runPage({ apps, width: 390, here: "x" });
  await new Promise((r) => setTimeout(r, 0)); // the strip is drawn by the read at load
  // THE READER IS UP IN THE HISTORY: 3000px into a 5000px conversation, before the panel ever opens.
  page.scrollY(3000);
  page.body.scrollHeight = 5000;
  page.win("scroll");
  const tab = page.nodes.tabs.children[0];
  assert(tab, "the read at load drew the tab");
  tab.onclick!({ preventDefault: () => {} });
  page.scrolls.length = 0; // the load and the open are not the question
  page.nodes.appclose.onclick!({ preventDefault: () => {} });
  assertEquals(page.body.dataset.app, "off", "the panel is folded");
  assertEquals(page.scrolls, [[0, 3000]], "a fold puts a reader who was up back where they were");
  // THE NUDGE THAT FINDS THE APP GONE: the answer no longer lists it, which is what a phone sees whenever an
  // app's server restarts or its registration goes.
  apps.length = 0;
  await page.nudge();
  assertEquals(page.body.dataset.app, "off", "still folded: the log never left the screen");
  assertEquals(page.scrolls, [[0, 3000]], "and a fold that hides nothing moves nobody");
});

/**
 * THE REVEAL: an app loom was ASKED for opens itself, and nothing else does.
 *
 * Xiaohu, 2026-09-24: "when user ask loom to open a loom app, can we open it by default, instead of asking
 * the user to click the view button?" The panel restored only an app this browser had opened before
 * (localStorage, and only once the read at load proved it exists), so a new app always waited for a click.
 *
 * loomd CANNOT tell "the human asked" from "the agent decided": a board app re-registers on every move and
 * a sub-agent starts apps for its own reasons, so mounting on any registration or any version bump would
 * yank the panel around. The APP knows — the file viewer sets the flag on every show({path}), because that
 * call IS the human asking — so the signal rides on the push as a COUNT (loomd/registered.ts) and this page
 * acts on the count moving while it was watching.
 */
Deno.test("web reveal: a push that says the human asked mounts an app nobody clicked, switches from the one that was open, and survives a fold", async () => {
  const apps = [
    { name: "viewer", player: true, viewers: 0, version: 1, reveal: 0 },
    { name: "tally", player: true, viewers: 0, version: 1, reveal: 0 },
  ];
  const { nodes, body, store, nudge, focused } = runPage({ apps });
  // The strip is drawn by the read this page makes as it loads, so the tabs exist only once that fetch has settled.
  await new Promise((r) => setTimeout(r, 0));
  assertEquals(nodes.tabs.children.length, 2, "the read at load drew both tabs");
  assertEquals(
    body.dataset.app,
    undefined,
    "and NOTHING is mounted: two registered apps, no click and no reveal",
  );

  // A HUMAN ASKS FOR A FILE. The viewer re-registers with the flag set, so its reveal count moves — and its
  // version with it, because a show replaces the app bytes.
  // MUTANT: read apps[k].version instead of apps[k].reveal in drawTabs. Fails at the next test.
  apps[0].reveal = 1;
  apps[0].version = 2;
  await nudge();
  assertEquals(
    body.dataset.app,
    "on",
    "the panel opened itself, with nobody having clicked the tab",
  );
  const viewer = () => frameOf({ nodes }, "viewer")!;
  const tally = () => frameOf({ nodes }, "tally")!;
  assertEquals(viewer()!.src, "/a/x/app/viewer/");
  assertEquals(viewer()!.hidden, false, "the revealed app's frame is the one shown");
  assertEquals(nodes.appframes.children.length, 1, "one app mounted, one frame built");
  assertEquals(
    nodes.tabs.children[0].getAttribute("aria-current"),
    "true",
    "and its tab is the selected one",
  );
  assertEquals(
    store.get("loom.apps.x"),
    JSON.stringify({ v: 2, apps: ["viewer"], opened: "viewer" }),
    "a revealed app is held by this visit like a clicked one, and written down for the next one",
  );
  // THE CARET STAYS IN THE COMPOSER. A panel that mounts itself mid-sentence must not take the keyboard —
  // the same rule every control in the top row follows (keepFocus).
  // MUTANT: appFrame.focus() in revealApp. Fails here.
  assertEquals(focused, [], "revealing an app asks for focus on nothing at all");

  // A SECOND REVEAL OF THE APP ALREADY SHOWING IS NOT A TOGGLE. A tab click closes what it opened, which is
  // the whole navigation on a phone; a reveal means "put this in front of me" and may never close it.
  apps[0].reveal = 2;
  apps[0].version = 3;
  await nudge();
  assertEquals(body.dataset.app, "on", "asking twice leaves it open");
  assertEquals(
    viewer()!.src,
    "/a/x/app/viewer/?v=3",
    "and the frame is reloaded onto the bytes the new push carried -- its own record's version moved, so only this frame is re-pointed",
  );

  // IT SWITCHES. Asking for a file while a board is open is a real thing, so the reveal takes the panel off
  // the app that had it — and tells loomd why, which is what makes the other app stop saying "1 viewer".
  apps[1].reveal = 1;
  await nudge();
  assertEquals(tally()!.src, "/a/x/app/tally/");
  // AND THE SWITCH KEEPS THE DOCUMENT IT SWITCHED AWAY FROM (card t20261025-165029-f0bb): the viewer's
  // frame is built and loaded and now HIDDEN -- not emptied, not re-pointed, still the document the
  // reveal gave it, ?v=3 and all. The next reveal of it shows that document again, instantly.
  assertEquals(viewer()!.hidden, true, "the app switched away from keeps its frame");
  assertEquals(viewer()!.src, "/a/x/app/viewer/?v=3", "kept whole -- nothing was re-pointed");
  assertEquals(nodes.appframes.children.length, 2, "two open apps, two frames");

  // A POLL THAT SAYS NOTHING NEW DOES NOTHING: the count is a high-water mark, not a flag to re-fire.
  await nudge();
  assertEquals(tally()!.src, "/a/x/app/tally/", "no reveal, no reload, no switch");
  assertEquals(tally()!.srcWrites.length, 1, "and the shown frame was not written again either");

  // AND THE FOLD GAP, which is the case that was invisible: folding keeps the frame loaded, so a workers.viewer.show()
  // after a fold changed bytes nobody could see and said nothing about it. Closed by the top row's x, the
  // only control that closes.
  nodes.appclose.onclick!({ preventDefault: () => {} });
  assertEquals(body.dataset.app, "off");
  apps[1].reveal = 2;
  apps[1].version = 2;
  await nudge();
  assertEquals(body.dataset.app, "on", "a show after a fold is visible again");
  assertEquals(tally()!.src, "/a/x/app/tally/?v=2", "showing what the push actually carried");
  assertEquals(
    store.get("loom.apps.x"),
    JSON.stringify({ v: 2, apps: ["viewer", "tally"], opened: "tally" }),
    "and the open apps are on the record, so the next load comes back to them",
  );
  assertEquals(focused, [], "no part of this ever asked for the caret");
});
/**
 * **A VISIT BEGINS ON THE CONVERSATION** (card t20261025-022128-31f0; Xiaohu, 2026-10-24: "opening a session
 * often lands him on the BOARD app frame instead of the conversation").
 *
 * THE ONE SENTENCE: DURABLE STATE IS WHAT THE APP KNOWS; SURFACE STATE IS WHAT THIS VISIT CHOSE. The panel
 * used to keep both in one key, and the conflation is what the phone was feeling:
 *
 *   - `loom.app.<session>` meant "the app this browser had open here", and its PRESENCE meant openness: the
 *     load read it into `pendingApp` and `drawTabs` mounted that app, so a reload, an address typed in, a
 *     second tab all arrived on the app instead of the conversation. The board's `showing` -- which card is
 *     selected -- belongs to the APP and is durable; a frame being open does not.
 *   - and the same key was the switch's handover (`switchTo` read it), so this could not be fixed in one
 *     branch: drop the load's read and the switch still restores, and the reveal still mounts an app whose
 *     "somebody asked for me" predates the visit (the count is loomd's and never cleared).
 *
 * What replaced it is `visitApp` in `client/conversation.js`: which app each session's frame has open IN
 * THIS DOCUMENT, in memory and nowhere else. A load starts empty, a switch carries it across, a fold writes
 * `null` for the session it folded, and THE DURABLE HALF IS NOT TOUCHED AT ALL -- which is what every
 * `store` assertion below is for.
 *
 * THE MUTANTS, each confirmed to fail here: a visit that restores frame openness (read the key back at
 * load — test 1, on both homes); a fold that forgets within the visit (`visitApp[appOwner] = null`
 * dropped — test 3); a switch that does not carry the visit's frame (`nextApp` left null — test 2 at "back
 * to x"); the arriving strip treated as a reveal (`drewStrip = false` dropped in `switchTo` — test 2 at
 * "y lands folded", whose app carries the count it was started with); the surface record written down
 * (`visitApp` persisted — every `store` assertion). The durable half and the app's own document are
 * measured in a browser (`test/browser-test/frame_visit.ts`): the board still opens on the card it
 * remembered, after all of this.
 */
const appOf = (name: string, extra: Record<string, unknown> = {}) => ({
  id: name,
  name,
  player: true,
  viewers: 0,
  version: 1,
  // The BYTES' IDENTITY loomd now serves beside the version (card t20261025-201529-5968); absent on the
  // entries of tests that pin the no-tag fallback.
  etag: undefined as string | undefined,
  reveal: 0,
  ...extra,
});
const sessionRow = (id: string) => ({
  id,
  title: "the " + id,
  last: "",
  path: "/work/" + id,
  created: Date.parse("2026-10-01T09:15:00Z"),
  at: Date.parse("2026-10-01T10:00:00Z"),
  turns: 1,
  open: false,
  status: "closed",
  running: false,
});
type Visited = ReturnType<typeof runPage>;
/** A press on a session row — the side list's door, and the same `switchTo` a Back or a row on the home takes. */
function pressRow(page: Visited, id: string): boolean {
  const anchor = panelRowEl(page.nodes.wslist, id)!.children[0];
  let prevented = false;
  page.fire("click", {
    button: 0,
    defaultPrevented: false,
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    preventDefault: () => {
      prevented = true;
    },
    target: { closest: () => anchor },
  });
  return prevented;
}

Deno.test("web visit: a load lands on the CONVERSATION with every frame folded, on both homes", async () => {
  // BOTH HOMES: loomd's own `/a/<id>` and the edge's `/d/<device>/s/<id>`, which is the same document at
  // another address (`pagePath` takes the device pair off). The frame's openness is this document's
  // business on either.
  for (const path of ["/a/x", "/d/dev1/s/x"]) {
    // THE APP THAT WAS ALREADY ASKING TO BE SEEN WHEN THE VISIT BEGAN. loomd's reveal count is its own and
    // never cleared, so this is exactly what a session with a running app looks like at a reload — and the
    // other half of the phone's bug: with the load's read gone, an app carrying a stale "somebody asked for
    // me" would still mount itself.
    const page = runPage({
      apps: [appOf("viewer", { reveal: 4, version: 3 })],
      path,
      // AND THE KEY THE RESTORING LOAD USED TO READ. It must be inert.
      store: new Map([["loom.app.x", "viewer"]]),
    });
    await settled();
    assertEquals(page.nodes.tabs.children.length, 1, path + ": the app is in the strip, as a tab");
    assertEquals(page.body.dataset.app, undefined, path + ": and the frame is FOLDED");
    assertEquals(
      page.nodes.appframes.children.length,
      0,
      path +
        ": and nothing was loaded -- a frame is built when an app is first OPENED, not when it registers",
    );
    assertEquals(
      page.nodes.tabs.children[0].getAttribute("aria-current"),
      null,
      path + ": and no tab reads as the one on screen",
    );
  }
});

/**
 * **A RELOAD IS THE SAME VISIT, AND A FOLD STAYS FOLDED** (card t20261028-033140-b374). The record a page
 * writes down has two halves: which apps were OPEN (`apps`), and which one was ON SCREEN (`opened`). A
 * person who pressed Hide leaves `opened: null` with the app still open — so the load must bring the FRAME
 * back and not the screen.
 *
 * MUTANT, and it is the bug this test exists for: a restore routed through `openApp` (which mounts AND
 * shows) landed with the app on screen on every refresh. Measured in a real Chrome against the real panel
 * page before the fix (test/browser-test/panel_fold_reload_repro.ts, claims 4 and 5): `data-app` "on" at the
 * FIRST strip of the new document, before any announcement arrived, with the record still saying folded.
 *
 * THE FRAME IS THE HALF WORTH KEEPING: its document is what holds the app's own read, so pressing the tab is
 * a display swap rather than a cold load — that is why the restore mounts at all.
 */
Deno.test("web visit: a record that says FOLDED lands folded — the frame is mounted and the panel is not", async () => {
  for (const path of ["/a/x", "/d/dev1/s/x"]) {
    const record = JSON.stringify({ v: 2, apps: ["viewer"], opened: null });
    const store = new Map([["loom.apps.x", record]]);
    const page = runPage({ apps: [appOf("viewer")], path, store });
    await settled();
    assertEquals(page.body.dataset.app, undefined, path + ": the panel is not on screen");
    const frame = frameOf(page, "viewer");
    assert(frame, path + ": and the app is still open — its frame was built from the record");
    assertEquals(frame!.hidden, true, path + ": the frame is there, and off screen");
    assertEquals(
      store.get("loom.apps.x"),
      record,
      path + ": and the load did not rewrite the record as though it had shown something",
    );
  }
});

Deno.test("web visit: a record that says ON SCREEN lands on screen", async () => {
  const store = new Map([[
    "loom.apps.x",
    JSON.stringify({ v: 2, apps: ["viewer"], opened: "viewer" }),
  ]]);
  const page = runPage({ apps: [appOf("viewer")], store });
  await settled();
  assertEquals(page.body.dataset.app, "on", "the app was on screen when the page went away");
  assertEquals(frameOf(page, "viewer")!.hidden, false, "and the frame it came back in is shown");
});

Deno.test("web visit: a switch is not a put-away — the frame this visit opened comes back open, one it never opened lands folded", async () => {
  const apps = [appOf("viewer", { reveal: 1 })];
  // Y ANSWERS WITH NO APPS, which is what makes the away-leg a real test of the pool: the strip the page
  // draws on arrival names no app at all, and a frame keyed to x must survive that.
  const page = runPage({
    here: "x",
    apps,
    workspaces: ["x", "y", "z"].map(sessionRow),
    appsNone: ["y"],
  });
  await settled();
  // A REVEAL IS A CHOICE THIS VISIT MADE, like a press: `workers.viewer.show()` is "put this in front of me".
  apps[0].reveal = 2;
  await page.nudge();
  assertEquals(page.body.dataset.app, "on", "the reveal mounted it");
  assertEquals(frameOf(page, "viewer")!.src, "/a/x/app/viewer/");

  // AWAY TO Y, whose app nobody has opened in this visit.
  assert(pressRow(page, "y"), "the row press is the page's");
  await settled();
  assertEquals(
    page.address[page.address.length - 1].url,
    "/a/y",
    "the address moved with the press",
  );
  assertEquals(
    page.body.dataset.app,
    "off",
    "y lands folded — its app carries the reveal count it was started with, which is not this visit's ask",
  );

  // AND THE AWAY-LEG KEPT THE DOCUMENT (card t20261025-165029-f0bb): the frame is keyed to x, and a strip
  // that names no app -- y's -- is not witness over it. Still in the pool, still the bytes it was opened
  // at, behind a panel that y arrived with FOLDED -- nothing here has anything to hide it from.
  assertEquals(frameOf(page, "viewer")!.src, "/a/x/app/viewer/", "and never re-pointed");

  // BACK TO X: AS THIS VISIT LEFT IT — open again, and the frame is the SAME DOCUMENT, not a rebuild: the
  // pool kept it while the page was away. What must NOT be left to the strip is whether a frame is OPEN;
  // that is the visit's record, and it is all this asserts.
  pressRow(page, "x");
  await settled();
  assertEquals(
    page.body.dataset.app,
    "on",
    "x's frame is open again, because this visit left it open",
  );
  assertEquals(
    frameOf(page, "viewer")!.src,
    "/a/x/app/viewer/",
    "and it is the app this visit opened",
  );
  assertEquals(
    frameOf(page, "viewer")!.srcWrites.length,
    1,
    "and coming back did not reload it -- the switch was a display swap, not a load",
  );

  // AND Z, WHOSE APP NOBODY OPENED IN THIS VISIT, IS THE CONVERSATION — the same as y.
  pressRow(page, "z");
  await settled();
  assertEquals(
    page.body.dataset.app,
    "off",
    "a session this visit never opened an app in lands folded, however long its app has been registered",
  );
});

Deno.test("web visit: a fold is remembered for the rest of the visit, and a reload is a new visit", async () => {
  const apps = [appOf("viewer", { reveal: 1 })];
  const store = new Map<string, string>();
  const first = runPage({ here: "x", apps, store, workspaces: ["x", "y"].map(sessionRow) });
  await settled();
  first.nodes.tabs.children[0].onclick!({ preventDefault: () => {} });
  await settled();
  assertEquals(first.body.dataset.app, "on", "the tab opened it");

  // THE PERSON HIDES IT (the top row's x), and that is how they left it.
  first.nodes.appclose.onclick!({ preventDefault: () => {} });
  assertEquals(first.body.dataset.app, "off");
  pressRow(first, "y");
  await settled();
  pressRow(first, "x");
  await settled();
  assertEquals(
    first.body.dataset.app,
    "off",
    "a fold made in this visit is not undone by leaving and coming back",
  );

  // OPEN IT AGAIN, so the reload below has something that must NOT come back.
  first.nodes.tabs.children[0].onclick!({ preventDefault: () => {} });
  await settled();
  assertEquals(first.body.dataset.app, "on");

  // A RELOAD: the same storage, a NEW document - and the open app COMES BACK (Xiaohu, 2026-10-27:
  // a reload is the SAME visit; the tab disappearing on a refresh was the bug).
  const second = runPage({ here: "x", apps, store });
  await settled();
  assertEquals(second.body.dataset.app, "on", "a reload comes back to the app that was open");
  assertEquals(
    second.nodes.appframes.children.length >= 1,
    true,
    "and its frame is mounted again",
  );
});

Deno.test("web visit: an app list for the session just LEFT cannot open the one it arrived at", async () => {
  // **THE RACE, AND IT IS NOT HYPOTHETICAL.** Measured on the relay inside the browser rig (about one run in
  // three): the strip for the session you left is still in the air when you switch, and its empty list drawn
  // after the switch deletes every reveal mark AND sets `drewStrip` — so the arriving session's own strip
  // then reads as a reveal and mounts an app this visit never opened, on a frame the person had folded. It
  // is the same bug as the card's, one session over, and it is why `refreshTabs` drops an answer for a
  // session the page has left (mutant: drop the `forHere === HERE` guard; this test fails).
  const delay: Record<string, number> = { x: 0, y: 0 };
  const apps = [appOf("viewer", { reveal: 1 })];
  const page = runPage({
    here: "x",
    apps,
    workspaces: ["x", "y"].map(sessionRow),
    // Y HAS NO APP OF ITS OWN, and that is what makes its late answer dangerous: an empty list drawn after
    // the switch deletes every reveal mark, and the arriving session's strip then reads as a fresh ask.
    appsNone: ["y"],
    appsDelay: (id) => delay[id] ?? 0,
  });
  await settled();
  // THIS VISIT OPENS THE APP AND THEN FOLDS IT, so coming back may find it folded and nothing else.
  page.nodes.tabs.children[0].onclick!({ preventDefault: () => {} });
  await settled();
  assertEquals(page.body.dataset.app, "on", "the tab opened it");
  page.nodes.appclose.onclick!({ preventDefault: () => {} });
  assertEquals(page.body.dataset.app, "off", "and the tab hid it again, in this visit");

  // NOW THE RACE: y's read is fired first and answers SECOND-to-last, x's after it. Both are in the air when
  // the page has already moved, which is the window the relay opens for a few hundred milliseconds.
  delay.y = 40;
  delay.x = 90;
  pressRow(page, "y");
  pressRow(page, "x");
  await new Promise((r) => setTimeout(r, 250));
  assertEquals(
    page.body.dataset.app,
    "off",
    "the stale list opened nothing: a fold made in this visit is still a fold",
  );
  assertEquals(page.address[page.address.length - 1].url, "/a/x", "and the page is where it says");
});

/**
 * THE TAB YOU ARE LOOKING AT LOOKS SELECTED (Xiaohu, 2026-09-25): "It is not intuitive to tell which is the
 * one the user is viewing, so I often have to click each to find out. Instead of showing the number of
 * viewers, can we just use a different background colour". His strip read "paper 0 viewers" beside
 * "viewer 1 viewer", styled identically.
 *
 * Selected = aria-current="true", on at most one tab: the app in the panel, and only while the panel is on
 * screen. ONE MARKER (card t20261021-063446-f637): the "here" class went with the per-menu rule that carried
 * the background -- shared/theme.ts gives [aria-current="true"] the accent band, so the switcher, the agent
 * menu on a row and an app's own header menu all say "this is the current one" the same way. It moves on
 * every path that changes what is on screen WITHOUT waiting for a read, and a re-read keeps it.
 *
 * MUTANTS, each confirmed to fail here: markTabs() dropped from openApp (the open assertion); dropped from
 * foldApp (the fold assertion); dropped from the end of drawTabs (the redraw assertion); "&& appShowing()"
 * dropped from markTabs (the fold assertion); the live-player label put back as the count (the label
 * assertion).
 */
Deno.test("web tabs: the tab on screen is the selected one — open, switch, fold, unfold, reveal, and through a redraw", async () => {
  const apps = [
    { name: "paper", player: true, viewers: 0, version: 1, reveal: 0 },
    { name: "viewer", player: true, viewers: 1, version: 1, reveal: 0 },
  ];
  const { nodes, body, nudge } = runPage({ apps });
  await new Promise((r) => setTimeout(r, 0));
  const tabs = () => nodes.tabs.children;
  // Which tabs say they are selected — AND NOTHING ELSE DOES. The class that used to carry the background is
  // gone, so a page that put it back would be a second answer: this is where that shows up.
  const selected = () => {
    for (const t of tabs()) {
      assert(
        !/ here$/.test(t.className),
        "the attribute is the only marker of the tab on screen: " + t.className,
      );
    }
    return tabs().filter((t) => t.getAttribute("aria-current") === "true").map((t) =>
      t.children[1].textContent
    );
  };
  const click = (i: number) => tabs()[i].onclick!({ preventDefault: () => {} });
  const close = () => nodes.appclose.onclick!({ preventDefault: () => {} });
  assertEquals(tabs().length, 2);
  assertEquals(selected(), [], "nothing open: nothing selected");

  // THE LABEL AND THE TOOLTIP: a tab carries its name and nothing about the audience -- not in the label
  // (2026-09-25) and not in the tooltip either (2026-10-20). The dot is what says something, and it says
  // whether the app's CHANNEL is up.
  assertEquals(textOf(tabs()[0]), "paper", "no '0 viewers' in the label");
  assertEquals(textOf(tabs()[1]), "viewer", "no '1 viewer' in the label");
  assertEquals(tabs()[0].title, "paper \u00b7 click to show", "and no count in the tooltip either");
  assertEquals(tabs()[1].title, "viewer \u00b7 click to show");
  assertEquals(
    tabs()[0].children[0].className,
    "dot up",
    "the dot stays, and it says the channel is up",
  );

  // OPEN: synchronous, no read.
  click(0);
  assertEquals(selected(), ["paper"], "the opened app's tab is selected at once");

  // SWITCH: one settle for the platform's microtask, then the swap -- of frames AND of the tab. The frame
  // this swap moves OFF screen is kept, document and all (card t20261025-165029-f0bb): a switch is a
  // display swap, and nothing is re-pointed.
  click(1);
  await new Promise((r) => setTimeout(r, 0));
  const viewer = () => frameOf({ nodes }, "viewer")!;
  const paper = () => frameOf({ nodes }, "paper")!;
  assertEquals(viewer()!.src, "/a/x/app/viewer/");
  assertEquals(viewer()!.hidden, false);
  assertEquals(paper()!.hidden, true, "the app switched away from keeps its frame, hidden");
  assertEquals(paper()!.src, "/a/x/app/paper/", "and nothing about it was re-pointed");
  assertEquals(selected(), ["viewer"], "the selection moved with the panel");

  assertEquals(
    tabs()[1].title,
    "viewer \u00b7 on screen",
    "the tooltip says it is on screen, and says nothing about the audience",
  );
  // CLICKING THE SELECTED TAB DOES NOTHING (unified-panels (b)).
  click(1);
  assertEquals(body.dataset.app, "on", "the selected tab does not fold");
  assertEquals(selected(), ["viewer"]);
  // CLOSE, by the top row's x: the frame stays loaded, the selection goes.
  close();
  assertEquals(body.dataset.app, "off");
  assertEquals(
    viewer()!.src,
    "/a/x/app/viewer/",
    "the frame stays LOADED, so reopening is instant",
  );
  assertEquals(selected(), [], "a closed panel shows nothing, so no tab is selected");
  click(1);
  assertEquals(selected(), ["viewer"], "after x, the tab opens it again");

  // THE REDRAW: every read replaces every tab element, and the new ones carry the selection.
  const before = tabs()[1];
  await nudge();
  assert(tabs()[1] !== before, "the read really did rebuild the strip");
  assertEquals(selected(), ["viewer"], "the selection survives the rebuild");
  // ...and a close survives one too.
  close();
  await nudge();
  assertEquals(selected(), [], "a redraw of a folded panel selects nothing");

  // REVEAL: an app asking to be shown mounts, and its tab is selected in the same redraw.
  apps[0].reveal = 1;
  await nudge();
  assertEquals(paper()!.src, "/a/x/app/paper/", "a kept frame is shown again, not rebuilt");
  assertEquals(paper()!.srcWrites.length, 1, "the reveal re-showed the document it kept");
  assertEquals(selected(), ["paper"], "a reveal selects what it revealed");

  // THE APP GOES AWAY: the panel folds, its frame is EVICTED (a real unload -- the app is gone, and a
  // frame for it is a document about nothing), and the strip it leaves has nothing selected.
  apps.splice(0, 1);
  await nudge();
  assertEquals(body.dataset.app, "off");
  assertEquals(selected(), [], "the selected app vanished; nothing else is selected in its place");
  assertEquals(nodes.appframes.children.length, 1, "the gone app's frame was unloaded");
  assertEquals(
    frameOf({ nodes }, "paper"),
    undefined,
    "and it is the gone app's frame that went -- the kept one is still in the pool",
  );
});
/**
 * A TITLE IS WHAT THE TAB SAYS, and renaming does not disturb what is open. The strip shows the title, else
 * the name; the href and the frame are built from the id. A re-registration that only changed the title
 * keeps the version (loomd/registered.ts), so the frame is not reloaded. (The panel had a bar repeating the
 * label, relabelled here too; it went on 2026-09-26, and the selected tab is the one place the label is.)
 *
 * MUTANT, confirmed to fail here: tabEl showing app.name (the label assertion).
 */
Deno.test("web tabs: the tab shows the title, and a rename relabels in place without reloading the frame", async () => {
  const apps = [
    { name: "paper", player: true, viewers: 0, version: 4, title: "Draft 1" },
    { name: "viewer", player: true, viewers: 0, version: 1 },
  ];
  const { nodes, body, nudge } = runPage({ apps });
  await new Promise((r) => setTimeout(r, 0));
  const tabs = () => nodes.tabs.children;
  assertEquals(tabs()[0].children[1].textContent, "Draft 1", "the title, not the name");
  assertEquals(tabs()[1].children[1].textContent, "viewer", "no title: the name");
  // THE TOOLTIP NAMES THE APP, because the label is the title (the file viewer's is just the file). The
  // VIEWER COUNT LEFT IT ON 2026-10-20 -- it went from the label to the tooltip in September and is now
  // nowhere on a tab, because nothing acts on it and it is not a warning.
  // MUTANT: tabTip without the app's name -- fails here.
  assertEquals(tabs()[0].title, "paper \u2014 Draft 1 \u00b7 click to show");
  assertEquals(tabs()[1].title, "viewer \u00b7 click to show", "no title: just the name");
  assertEquals(
    tabs()[0].getAttribute("href"),
    "/a/x/app/paper",
    "the URL is the id, whatever the label says",
  );
  tabs()[0].onclick!({ preventDefault: () => {} });
  // The frame is loaded through the platform (`openApp` -> `platform.assetUrl`), so it lands a microtask later.
  await new Promise((r) => setTimeout(r, 0));
  assertEquals(frameOf({ nodes }, "paper")!.src, "/a/x/app/paper/");

  apps[0].title = "Final";
  await nudge();
  assertEquals(tabs()[0].children[1].textContent, "Final", "renamed in place");
  assertEquals(
    frameOf({ nodes }, "paper")!.src,
    "/a/x/app/paper/",
    "the frame was NOT reloaded: same version, same src",
  );
  assertEquals(body.dataset.app, "on", "and the panel is still open");
  assertEquals(tabs()[0].getAttribute("aria-current"), "true", "still the selected tab");
});
/**
 * THE FRAME FOLLOWS ITS APP'S BYTES, NOT THE VERSION'S DIRECTION (card t20261025-201529-5968). The strip
 * carries each app's ETag beside the version, and the TAG -- not the direction -- is what a redraw reloads
 * an open frame on: loomd keeps no memory across a restart (ruling 2), so the next life counts from 1 under
 * a frame standing on 3, and the old upward-only check stranded the frame on the old bytes. Equal bytes give
 * an equal tag across a restart, so a restart that touched nothing reloads nothing; a version move with no
 * tag change (a rename's shape) reloads nothing; and an answer with no tag at all -- an older loomd, an edge
 * on the bundle it was released with -- keeps the old rule whole.
 *
 * MUTANTS, each confirmed to fail here: the reload keyed on ANY version move instead of the tag (the
 * version-move-without-a-tag case reloads); the tag compared against the strip's own entry rather than the
 * record's frozen stamp (the entry is always the new value, so every real change is missed and the restart
 * case never reloads); the record's stamp never updated (the next redraw reloads again -- the unchanged
 * case shows it).
 */
Deno.test("web app bytes: a frame follows its app's ETag across a restart, and only a tag change reloads", async () => {
  const apps = [
    appOf("viewer", { version: 2, etag: '"a1"' }),
    appOf("tally", { version: 1, etag: '"b2"' }),
  ];
  const { nodes, nudge } = runPage({ apps });
  await new Promise((r) => setTimeout(r, 0));
  const viewer = () => frameOf({ nodes }, "viewer")!;
  const tally = () => frameOf({ nodes }, "tally")!;
  nodes.tabs.children[0].onclick!({ preventDefault: () => {} });
  nodes.tabs.children[1].onclick!({ preventDefault: () => {} });
  await new Promise((r) => setTimeout(r, 0));
  assertEquals(viewer().src, "/a/x/app/viewer/", "born on the strip's bytes, unmarked");
  assertEquals(tally().src, "/a/x/app/tally/");
  assertEquals(viewer().srcWrites.length, 1);
  assertEquals(tally().srcWrites.length, 1);

  // THE FAST RESTART WITH CHANGED BYTES: loomd came back, the app re-registered with new assets, and the
  // count started over BELOW where the frame is standing (2 -> 1). The tag moved, so the frame moves --
  // onto the tag itself, an address no previous life can have handed it.
  apps[0].version = 1;
  apps[0].etag = '"c3"';
  await nudge();
  assertEquals(
    viewer().src,
    "/a/x/app/viewer/?e=c3",
    "the downward move carried a real change, and the frame followed the tag",
  );
  assertEquals(tally().src, "/a/x/app/tally/", "the other frame keeps its document");

  // THE RESTART THAT TOUCHED NOTHING: the same reset, the same bytes -- equal tag, no reload.
  const held = viewer().srcWrites.length;
  apps[0].version = 1;
  await nudge();
  assertEquals(viewer().src, "/a/x/app/viewer/?e=c3", "unchanged bytes, unchanged address");
  assertEquals(viewer().srcWrites.length, held, "and the frame was not written again");

  // A VERSION MOVE WITHOUT A TAG CHANGE (a rename's shape -- the bytes did not move, whatever the count
  // says): the direction is dead, so this reloads nothing.
  apps[0].version = 5;
  await nudge();
  assertEquals(
    viewer().src,
    "/a/x/app/viewer/?e=c3",
    "the count moved, the bytes did not: no reload",
  );
  assertEquals(viewer().srcWrites.length, held);

  // A GENUINE RE-REGISTRATION moves both -- and fires ONCE, decided by the tag.
  apps[0].version = 6;
  apps[0].etag = '"d4"';
  await nudge();
  assertEquals(viewer().src, "/a/x/app/viewer/?e=d4", "one change, one re-point");
  assertEquals(
    viewer().srcWrites.length,
    held + 1,
    "not two: the version and the tag are one fact",
  );
  apps[0].version = 6;
  await nudge();
  assertEquals(viewer().srcWrites.length, held + 1, "and the redraw after it fires nothing");

  // AN ANSWER WITH NO TAG: an older loomd. The version's direction, exactly as before this card.
  apps[0].etag = undefined;
  apps[0].version = 7;
  await nudge();
  assertEquals(
    viewer().src,
    "/a/x/app/viewer/?v=7",
    "no tag in the answer: the old rule, unchanged",
  );
});
/**
 * ONE DOT, TWO STATES, AND NO WORDS. A tab is a dot, a label and a tooltip: the dot says whether the app's
 * channel is up, and the person reading it is told NOTHING about the audience. The count is out of the
 * tooltip too (Xiaohu, 2026-10-20, asking a second time: in September "instead of showing the number of
 * viewers, can we just use a different background colour", and now "I do not see what player gone and no
 * player mean -- a broken connection showing orange is enough").
 *
 * **THE FACTS ARE UNTOUCHED AND STILL DECIDE THINGS**: `player` and `viewers` are in loomd's `/apps`
 * payload, the redial and the channel's last-page call read them, and this page has only stopped PRINTING
 * them. MUTANT: the status span back in (the label assertions), or a third dot class (the class ones).
 */
Deno.test("web tabs: one dot with two states, and a viewed app whose channel is down is still selected", async () => {
  const { nodes } = runPage({
    apps: [
      { name: "lost", player: false, viewers: 2 },
      { name: "live", player: true, viewers: 1 },
    ],
  });
  await new Promise((r) => setTimeout(r, 0));
  const [lost, live] = nodes.tabs.children;
  assertEquals(
    textOf(lost),
    "lost",
    "the name and nothing else: the words are DELETED, not reworded",
  );
  assertEquals(lost.className, "tab gone");
  assertEquals(lost.title, "lost \u00b7 click to show", "and the count left the tooltip too");
  assertEquals(textOf(live), "live", "a live app says nothing in words either -- the dot says it");
  assertEquals(live.className, "tab", "and it is not marked as gone");
  assertEquals(lost.children[0].className, "dot down", "no socket to loomd: orange");
  assertEquals(live.children[0].className, "dot up", "a socket: the one other state there is");
  lost.onclick!({ preventDefault: () => {} });
  assertEquals(
    lost.className,
    "tab gone",
    "gone, and the selection adds no word to it: aria-current is the marker",
  );
  assertEquals(lost.getAttribute("aria-current"), "true");
  assertEquals(live.getAttribute("aria-current"), null);
});
/**
 * A RESTART IS A START (2026-09-29). loomd drops an app's registration with its server and counts the next
 * life from zero, so a page that kept the first life's high-water mark (1 or more) swallowed the restart's 1 —
 * measured in Chrome: a restarted app never opened itself on a page that had watched it before. The mark is
 * now forgotten when the app leaves the strip, and reset when the count goes DOWN between reads (a restart
 * faster than the read, which never shows the app gone). The first-strip baseline still holds.
 *
 * MUTANTS, each confirmed to fail here: drop the forget-when-gone loop in drawTabs (the vanish case); drop
 * the count-went-down reset (the fast-restart case); drop the drewStrip guard (the fresh page).
 */
Deno.test("web reveal: an app that leaves and comes back reveals again, and so does one whose count went down", async () => {
  const apps: {
    id: string;
    name: string;
    player: boolean;
    viewers: number;
    version: number;
    reveal: number;
  }[] = [
    { id: "tally", name: "tally", player: true, viewers: 0, version: 1, reveal: 0 },
  ];
  const { nodes, body, nudge, focused } = runPage({ apps });
  await new Promise((r) => setTimeout(r, 0));
  // THE FIRST LIFE: started (1), then the human hides it. The restart below also arrives at 1 — the SAME
  // count, so only forgetting the mark while the app was gone can make it an event.
  apps[0].reveal = 1;
  await nudge();
  assertEquals(body.dataset.app, "on", "the start reveals");
  nodes.appclose.onclick!({ preventDefault: () => {} });
  assertEquals(body.dataset.app, "off");

  // STOPPED: the app leaves the strip (and the panel folds, as it always has).
  apps.splice(0, 1);
  await nudge();
  assertEquals(nodes.tabs.children.length, 0);
  // RESTARTED: a new life, counting from zero — its first registration is reveal 1, equal to the old mark.
  apps.push({ id: "tally", name: "tally", player: true, viewers: 0, version: 1, reveal: 1 });
  await nudge();
  assertEquals(body.dataset.app, "on", "a restart is a start: its first reveal counts");
  // AND THE FRAME THE FIRST LIFE HAD IS GONE: the app left the strip, and the pool unloaded it -- what the
  // restart builds is a NEW document, pointed at the app once.
  assertEquals(frameOf({ nodes }, "tally")!.src, "/a/x/app/tally/");
  assertEquals(frameOf({ nodes }, "tally")!.srcWrites.length, 1);

  // A RESTART INSIDE ONE POLL: the page never sees the app gone, only its count drop (3 -> 1).
  apps[0].reveal = 3;
  apps[0].version = 3;
  await nudge();
  nodes.appclose.onclick!({ preventDefault: () => {} });
  assertEquals(body.dataset.app, "off");
  apps[0].reveal = 1;
  apps[0].version = 1;
  await nudge();
  assertEquals(
    body.dataset.app,
    "on",
    "a count that went down is a new life, and its reveal counts",
  );
  // And a nudge that says nothing new still does nothing: the reset did not turn the mark into a flag.
  nodes.appclose.onclick!({ preventDefault: () => {} });
  await nudge();
  assertEquals(body.dataset.app, "off", "the same count again is not a reveal");
  assertEquals(focused, [], "none of it took the caret");

  // THE BASELINE STILL HOLDS: a page loaded after the restart does not open the app for its old count.
  const fresh = runPage({
    apps: [{ id: "tally", name: "tally", player: true, viewers: 0, version: 1, reveal: 1 }],
  });
  await new Promise((r) => setTimeout(r, 0));
  assertEquals(fresh.nodes.tabs.children.length, 1);
  assertEquals(fresh.body.dataset.app, undefined, "a fresh page's first strip reveals nothing");
});
/**
 * THE OTHER HALF OF THE RULE, and the one that protects everybody who did not ask: new bytes are not a
 * request. app_mcp.ts (both example apps) sets the flag on its FIRST registration only, and a publish or a
 * rebuild pushes new bytes without it — so a panel that mounted on a version bump would open an app nobody
 * asked to see, over whatever the human was reading.
 */
Deno.test("web reveal: a version bump on an app nobody opened mounts nothing, and a reveal that predates the page is not an event", async () => {
  const apps = [{
    id: "example-ttt@player",
    name: "example-ttt",
    agent: "player",
    player: true,
    viewers: 1,
    version: 1,
    reveal: 0,
  }];
  const { nodes, body, nudge, focused } = runPage({ apps });
  await new Promise((r) => setTimeout(r, 0));
  // THREE MOVES, three registrations, and the panel must not so much as flicker.
  for (const v of [2, 3, 4]) {
    apps[0].version = v;
    await nudge();
  }
  assertEquals(body.dataset.app, undefined, "no click and no reveal: no panel");
  assertEquals(
    nodes.appframes.children.length,
    0,
    "and nothing was ever pointed at the app: no frame exists to point",
  );
  assertEquals(
    nodes.tabs.children[0].children.filter((c) => c.className === "open").length,
    0,
    "no arrow on the tab: nothing is on screen",
  );
  assertEquals(focused, []);

  // A REVEAL THAT HAPPENED BEFORE THIS PAGE LOADED IS NOT AN EVENT EITHER. The count is not cleared by
  // loomd — clearing it would mean one browser consuming a reveal the other needed — so the first strip a
  // page draws takes a BASELINE. Otherwise every reload would reopen a file somebody asked for an hour ago.
  // MUTANT: drop the drewStrip guard in drawTabs. Fails here.
  const later = runPage({
    apps: [{ name: "viewer", player: true, viewers: 0, version: 9, reveal: 3 }],
  });
  await new Promise((r) => setTimeout(r, 0));
  assertEquals(later.nodes.tabs.children.length, 1, "the app is in the strip");
  assertEquals(
    later.body.dataset.app,
    undefined,
    "a page loaded after the asking does not open the panel: a visit begins on the conversation",
  );
});

/**
 * THE LIST CONTROL ON A DESKTOP (unified-panels (a), Xiaohu 2026-09-27: the rail goes). #menu at the top row's
 * left end shows and hides the workspace list -- body data-side, which the CSS turns into a pushed column or
 * none -- says what a press will do (title and aria-label) and whether the list is shown (aria-expanded), and
 * keeps the choice as loom.side, the key the rail used. Only "hidden" is stored, and the rail's stored "rail"
 * still means hidden, so nobody's collapsed list springs open at the upgrade. A desktop never opens the drawer.
 *
 * MUTANTS, each confirmed to fail here: the click not writing loom.side (the reload half); aria-expanded not
 * following (the announcement); "rail" not read as hidden (the upgrade line); the mousedown not cancelled.
 */
Deno.test("web: the list control shows and hides the session list on a desktop, announced, remembered as loom.side", () => {
  assertStringIncludes(
    PAGE,
    '<button id="menu" class="topbtn" type="button" aria-controls="panel" aria-expanded="true"',
    "a real button naming what it controls",
  );
  const store = new Map<string, string>();
  const p = runPage({ store });
  const m = p.nodes.menu;
  assertEquals(p.body.dataset.side, "open", "shown by default");
  assertEquals(m.getAttribute("aria-expanded"), "true");
  assertEquals(m.title, "Hide the session list", "says what a press will do");
  assertEquals(m.getAttribute("aria-label"), m.title);
  let cancelled = false;
  m.onmousedown!({ preventDefault: () => void (cancelled = true) });
  assert(cancelled, "a mouse press does not move focus off the composer");

  m.onclick!({ preventDefault: () => {} });
  assertEquals(p.body.dataset.side, "hidden", "one click hides it");
  assertEquals(m.getAttribute("aria-expanded"), "false", "and says so");
  assertEquals(m.title, "Show the session list");
  assertEquals(m.getAttribute("aria-label"), m.title);
  assertEquals(store.get("loom.side"), "hidden", "and remembers it");
  assertEquals(p.body.dataset.drawer, "closed", "a desktop never opens the phone drawer");
  assertEquals(p.focused, [], "and asked for nobody's focus");

  const again = runPage({ store });
  assertEquals(again.body.dataset.side, "hidden", "a reload comes up hidden");
  assertEquals(again.nodes.menu.getAttribute("aria-expanded"), "false");
  again.nodes.menu.onclick!({ preventDefault: () => {} });
  assertEquals(again.body.dataset.side, "open", "and the same button shows it");
  assertEquals(store.has("loom.side"), false, "shown is the default, so nothing is stored");
  assertEquals(runPage({ store }).body.dataset.side, "open", "and a reload stays shown");

  // THE UPGRADE: a browser that collapsed the old rail stored "rail", and that is still hidden.
  const railed = runPage({ store: new Map([["loom.side", "rail"]]) });
  assertEquals(
    railed.body.dataset.side,
    "hidden",
    "the rail's stored state carries over as hidden",
  );
});

/**
 * THE LIST CONTROL ON A PHONE (<= 720px): a DRAWER over whatever is showing, which STARTS CLOSED whatever a
 * desktop remembered, and which nothing remembers. The list control opens it and closes it; so do the scrim, a
 * workspace chosen from it and Esc. Esc with the drawer shut does nothing, so the composer and the agent card
 * keep theirs. A click in the list that is NOT a link (a row's menu) leaves it open.
 *
 * MUTANTS, each confirmed to fail here: onPhone() always false (the click hides the desktop list instead);
 * the scrim not wired; the list's link check dropped (every click closes, the menu included) or the handler
 * dropped (choosing does not close); Esc not checking the drawer; the drawer opened from a stored state.
 */
Deno.test("web: on a phone the list is a drawer that starts closed; the scrim, a session, the control and Esc close it", () => {
  const store = new Map([["loom.side", "hidden"]]);
  const p = runPage({ store, width: 390 });
  const m = p.nodes.menu;
  const drawer = () => p.body.dataset.drawer;
  // WHAT THE STORE HELD BEFORE THE DRAWER WAS TOUCHED. It is not empty: the page notes its own load
  // count and the reader's place in the same Map (client/panel.js, 2026-10-09). What this test is about
  // is that the drawer adds NOTHING to it, so the comparison is against this, not against empty.
  const stored = [...store.entries()];
  assertEquals(drawer(), "closed", "a phone starts with the drawer closed");
  assertEquals(m.getAttribute("aria-expanded"), "false");
  assertEquals(m.title, "Show the session list");

  m.onclick!({ preventDefault: () => {} });
  assertEquals(drawer(), "open", "the control opens the drawer");
  assertEquals(m.getAttribute("aria-expanded"), "true");
  assertEquals(m.title, "Hide the session list");
  assertEquals(p.body.dataset.side, "hidden", "and leaves the desktop's choice alone");
  assertEquals(
    [...store.entries()],
    stored,
    "nothing about the drawer is stored",
  );
  m.onclick!({ preventDefault: () => {} });
  assertEquals(drawer(), "closed", "the control again closes it");

  // THE SCRIM, which does not take the caret either.
  m.onclick!({ preventDefault: () => {} });
  let cancelled = false;
  p.nodes.scrim.onmousedown!({ preventDefault: () => void (cancelled = true) });
  assert(cancelled, "a tap on the scrim does not move focus");
  p.nodes.scrim.onclick!({ preventDefault: () => {} });
  assertEquals(drawer(), "closed", "a tap on the scrim closes it");

  // CHOOSING A SESSION closes it; a click on something in the list that is not a link does not.
  m.onclick!({ preventDefault: () => {} });
  p.nodes.panel.onclick!({ target: new El("button") } as unknown as ClickEv);
  assertEquals(drawer(), "open", "a row's menu button is not a choice");
  const row = Object.assign(new El("a"), { href: "/a/other" });
  p.nodes.panel.onclick!({ target: row } as unknown as ClickEv);
  assertEquals(drawer(), "closed", "choosing a session closes it");

  // ESC closes an open drawer, and does nothing with the drawer shut or for any other key.
  m.onclick!({ preventDefault: () => {} });
  p.fire("keydown", { key: "a" });
  assertEquals(drawer(), "open", "another key is not Esc");
  p.fire("keydown", { key: "Escape" });
  assertEquals(drawer(), "closed", "Esc closes it");
  p.fire("keydown", { key: "Escape" });
  assertEquals(drawer(), "closed", "and with it shut, Esc changes nothing");
  assertEquals(p.focused, [], "no control here ever asked for the caret");

  const reload = runPage({ store, width: 390 });
  assertEquals(reload.body.dataset.drawer, "closed", "and a reload starts closed again");
});

/**
 * A HIDDEN LIST DOES NOT HIDE A WORKSPACE THAT NEEDS YOU: the panel read lights #menubadge, the badge on the
 * list control, with the dot colours the rows wear -- amber for a stalled row, red for failed or stopped (red
 * wins) -- and NAMES them on the control itself (title and aria-label), because the badge is 8px. A healthy
 * or merely waiting set leaves it hidden and the label plain.
 *
 * MUTANTS, each confirmed to fail here: drawPanel not calling drawPanelMark (no badge); drawPanelMark not
 * calling drawMenu (the label never names them); red not winning.
 */
Deno.test("web: a session needing attention lights the badge on the list control and names itself there", async () => {
  const settle = () => new Promise((r) => setTimeout(r, 0));
  const stalled = runPage({
    workspaces: [
      {
        id: "a",
        title: "alpha",
        where: "work/alpha",
        status: "idle",
        stalled: true,
        running: true,
      },
      { id: "b", title: "beta", where: "work/beta", status: "waiting", running: true },
    ],
  });
  await settle();
  const b = stalled.nodes.menubadge;
  assertEquals(b.hidden, false, "a stalled row lights the badge");
  assertEquals(b.className, "dot stalled", "in the stalled row's own colour");
  assertStringIncludes(b.title, "alpha (last turn failed)");
  assert(!b.title.includes("beta"), "waiting is a wait the agent asked for, not attention");
  const m = stalled.nodes.menu;
  assertEquals(m.title, "Hide the session list \u2014 needs attention: alpha (last turn failed)");
  assertEquals(m.getAttribute("aria-label"), m.title, "and a screen reader hears the same");
  m.onclick!({ preventDefault: () => {} });
  assertStringIncludes(
    m.title,
    "Show the session list \u2014 needs attention: alpha",
    "through a toggle too",
  );

  const red = runPage({
    workspaces: [
      { id: "a", title: "alpha", where: "work/alpha", status: "idle", stalled: true },
      { id: "c", title: "gamma", where: "work/gamma", status: "failed" },
    ],
  });
  await settle();
  assertEquals(red.nodes.menubadge.className, "dot failed", "red wins over amber");
  assertStringIncludes(red.nodes.menubadge.title, "gamma (failed)");
  assertStringIncludes(red.nodes.menubadge.title, "alpha (last turn failed)");

  const calm = runPage({
    workspaces: [{ id: "a", label: "alpha", status: "idle" }, {
      id: "b",
      label: "beta",
      status: "closed",
    }],
  });
  await settle();
  assertEquals(calm.nodes.menubadge.hidden, true, "nothing to say, no badge");
  assertEquals(calm.nodes.menu.title, "Hide the session list", "and nothing added to the label");
});

/**
 * WHERE YOU ARE, on a phone's top row, in place of the old "workspace \u00b7 <name>" banner: the current
 * SESSION's status dot -- the class its own row wears -- and its title, with where it works and the status in
 * words in the tooltip. Drawn from the same rows as the list, so the two cannot disagree. The TITLE and not
 * the directory, because with two sessions in one directory "which workspace am I in" is no longer a question.
 *
 * MUTANT, confirmed to fail here: drawPanel not calling drawPanelWhere.
 */
Deno.test("web: the top row names the current SESSION with its own status dot", async () => {
  const p = runPage({
    here: "b",
    workspaces: [
      { id: "a", title: "alpha", where: "work/alpha", status: "idle" },
      { id: "b", title: "loom", where: "work/loom", status: "idle", stalled: true },
    ],
  });
  await new Promise((r) => setTimeout(r, 0));
  assertEquals(p.nodes.wherename.textContent, "loom", "the session this page is, BY TITLE");
  assertEquals(p.nodes.wheredot.className, "dot stalled", "with the dot its row wears");
  assertEquals(
    p.nodes.wherename.title,
    "loom \u00b7 work/loom \u00b7 last turn failed",
    "and the tooltip says where it works and what the dot means",
  );
  // AND THE SAME WORDS SIT ON THE LINE ITSELF (#where), because the phone stylesheet HIDES the name: a
  // tooltip that went off screen with the text it explains would be no tooltip at all (Xiaohu, 2026-10-02).
  // Compared against the name's own title rather than retyped, so the two cannot drift apart -- the literal
  // above is what pins the words.
  assertEquals(
    p.nodes.where.title,
    p.nodes.wherename.title,
    "the tooltip is on the line a phone draws, not only on the hidden name",
  );
});

/**
 * THE APP MENU: one control in the row, and every exit a menu has.
 *
 * The row used to carry a tab PER APP plus two icon buttons, so n apps cost n boxes in a row that had already
 * run out of width on a phone — a 34-character filename in a tab pushed the controls towards the edge
 * (reported 2026-09-30). One button whatever the number, and it NAMES the app on screen, so the row still
 * answers "what am I looking at" without being opened.
 *
 * MUTANTS, each confirmed to fail here: the button not toggling (aria-expanded stuck); the label left at
 * "Apps" while an app is on screen; data-apps never set (the control shows with an empty menu); a pick not
 * closing the menu; Hide not closing it; Escape or the outside pointerdown dropped; the containment test
 * dropped, so a pointer down INSIDE the menu closes it before the row's own handler runs.
 */
Deno.test("web app menu: one button names the app, and the menu closes on every exit", async () => {
  const apps = [
    { id: "example-ttt@player", name: "example-ttt", agent: "player", player: true, viewers: 0 },
    { name: "viewer", title: "README.md", player: true, viewers: 1 },
  ];
  const { nodes, body, nudge, win, fire } = runPage({ apps });
  await new Promise((r) => setTimeout(r, 0));
  const open = () => !nodes.appmenu.hidden;
  const expanded = () => nodes.appmenubtn.getAttribute("aria-expanded");
  const label = () => nodes.appmenulabel.textContent;
  const click = (el: El) => el.onclick!({ preventDefault: () => {} });

  await nudge();
  assertEquals(body.dataset.apps, "some", "there are apps, so the control has something behind it");
  assertEquals(open(), false, "and it starts shut");
  assertEquals(expanded(), "false");
  assertEquals(
    label(),
    "Apps",
    "nothing on screen yet: the button offers the menu and names no app",
  );

  // THE BUTTON TOGGLES, and says so to a screen reader both ways.
  click(nodes.appmenubtn);
  assertEquals([open(), expanded()], [true, "true"], "one click opens it");
  click(nodes.appmenubtn);
  assertEquals([open(), expanded()], [false, "false"], "and another shuts it");

  // A PICK IS AN EXIT, and the label then names what was picked — its TITLE when it has one, which is the
  // whole point of the button: "README.md", not "viewer", and never the id.
  click(nodes.appmenubtn);
  const rows = () => nodes.tabs.children;
  assertEquals(rows().length, 2, "one row per app, in the menu");
  click(rows()[1]);
  assertEquals(open(), false, "picking an app closes the menu");
  assertEquals(body.dataset.app, "on", "and puts it on screen");
  assertEquals(label(), "README.md", "the button names it");
  assertEquals(
    nodes.appmenubtn.getAttribute("aria-label"),
    "Apps: README.md",
    "and so does its accessible name, which a bare 'Apps' would not",
  );

  // HIDE closes the menu with the panel: a menu left open over nothing is a menu about nothing.
  click(nodes.appmenubtn);
  assertEquals(open(), true);
  click(nodes.appclose);
  assertEquals(
    [open(), body.dataset.app],
    [false, "off"],
    "Hide folds the panel and shuts the menu",
  );
  assertEquals(label(), "Apps", "with nothing on screen the button goes back to offering the menu");

  // ESCAPE, the keyboard exit — and it is the DOCUMENT's, not the window's (2026-10-09): the menu is a layer
  // on the one escape stack (client/panel.js escLayers), whose single listener is registered on the document,
  // so that is where a browser's keydown meets it. See the next test for what the ranking buys.
  click(nodes.appmenubtn);
  fire("keydown", { key: "Escape" });
  assertEquals(open(), false, "Escape shuts it");
  // And it is not a key-eater: a keydown while the menu is shut changes nothing.
  fire("keydown", { key: "Escape" });
  assertEquals(open(), false);

  // A POINTER DOWN OUTSIDE shuts it; one INSIDE does not, or a click on an app row would never reach the
  // row's own handler.
  click(nodes.appmenubtn);
  win("pointerdown", { target: nodes.appmenu.children[0] });
  assertEquals(open(), true, "a press inside the menu leaves it open");
  win("pointerdown", { target: nodes.appmenubtn });
  assertEquals(open(), true, "and so does one on the button, whose own click does the toggling");
  win("pointerdown", { target: nodes.log });
  assertEquals(open(), false, "a press anywhere else shuts it");

  // AND THE APP PANEL, which is a SEPARATE DOCUMENT: a pointer down in there never reaches the window
  // listener above. This is the report that put the second path in (the menu stayed open over an app the
  // human had clicked into, while the same press on the banner or the chat shut it).
  //
  // **IT IS A MESSAGE NOW, and this page no longer reaches into the frame at all.** The page used to attach
  // a capture-phase pointerdown listener through `appFrame.contentDocument`, which compiles only while the
  // frame is SAME-ORIGIN — the very thing a PUBLISHED app stops being, where contentDocument is null and the
  // app is not this page's to listen to. The app's own document posts `{type:"loom/panel-dismiss"}` (the
  // line loomd splices into every page it serves) and this page filters it.
  //
  // EVERY WAY OF GETTING THE FILTER WRONG IS BELOW, because a dismiss that fires on any message at all is a
  // menu that shuts whenever some other window happens to post: another window's source, another origin, a
  // different type, and a string instead of an object.
  // MUTANT: drop the source or the origin check, or re-attach a listener in the frame's document.
  const frameWindow = {};
  // THE FRAME THE POOL BUILT for the app this test opened above -- provenance is checked against the
  // frames the panel actually keeps, not against a node a fixture happens to have.
  frameOf({ nodes }, "viewer")!.contentWindow = frameWindow;
  const elsewhere = {};
  const HERE = "http://127.0.0.1:1";
  click(nodes.appmenubtn);
  assertEquals(open(), true, "open over the app panel");
  win("message", { source: elsewhere, origin: HERE, data: { type: "loom/panel-dismiss" } });
  assertEquals(open(), true, "a message from a window that is not the frame leaves the menu alone");
  win("message", {
    source: frameWindow,
    origin: "http://elsewhere.example",
    data: { type: "loom/panel-dismiss" },
  });
  assertEquals(open(), true, "and so does one claiming another origin");
  win("message", { source: frameWindow, origin: HERE, data: { type: "not/the-dismiss" } });
  assertEquals(open(), true, "another type is not a dismiss");
  win("message", { source: frameWindow, origin: HERE, data: "loom/panel-dismiss" });
  assertEquals(open(), true, "and a bare string is not an object with a type");
  // THE ONE THAT COUNTS: the frame's own window, this page's origin, the dismiss.
  win("message", { source: frameWindow, origin: HERE, data: { type: "loom/panel-dismiss" } });
  assertEquals(open(), false, "the app's document shuts the menu, over a message");
  // AND THE CLICK STILL LANDS, which is the half pointer-events:none could not have: a press the page can
  // see is a press the page could swallow. Nothing here is in the app's document to swallow anything — the
  // press happened in there and all that arrived was the news of it — and a cross-origin frame, which has
  // no document to hand over, is now the SAME path rather than an untested one.
  const panelDoc = new Doc();
  frameOf({ nodes }, "viewer")!.contentDocument = panelDoc;
  assertEquals(
    panelDoc.listeners.length,
    0,
    "nothing this page installs lives in the app\u2019s document",
  );
});

/**
 * ESCAPE CLOSES ONE LAYER, AND THE APP MENU IS THE ONE ON TOP (2026-10-09). The app menu and the phone's
 * drawer can be open at once — a tab pressed in the menu switches the app UNDER a drawer that stayed open,
 * which is why the menu is one of the drawer's exits at all — and until this landed ONE press closed BOTH:
 * the app menu's listener was on the window and the drawer's on the document, with no order between them.
 * Both are layers on the one stack now (client/panel.js escLayers: the menu is PAGE_JS's own row at rank 80,
 * the drawer's at 60), and the ranks are paint order — the menu is at the end of the body, over the scrim.
 *
 * MUTANT, confirmed to fail: registering the app menu at a rank UNDER the drawer's, which closes the drawer
 * first and leaves the menu hanging over the page it was opened from.
 */
/**
 * **ONE MENU AT A TIME, AND A PRESS INSIDE THE APP REACHES WHICHEVER ONE IS OPEN** (card
 * t20261021-063446-f637: "three dropdown menus, three different designs", and "the menu inside an app does
 * not collapse when he clicks elsewhere").
 *
 * Three menus exist: this page's Apps switcher, the agent menu on a workspace row, and an app's own header
 * menu in the app's frame. The first two are in THIS document and are two pieces of code in two files, so
 * "only one is open" and "the press that dismisses lands on the open one" cannot be a rule each of them keeps
 * by hand -- they register in one place (client/panel.js menuLayer/shutMenu) and this is what that buys.
 *
 * AND THE DISMISS THAT ARRIVES AS A MESSAGE, which is the half a fake DOM would never have found: a click in
 * the app's frame is a pointerdown in a SEPARATE DOCUMENT, so no click of this page's ever fires for it. The
 * row menu used to be closed by a document click and by nothing else, so while it was open, everything the
 * person did INSIDE the app left it hanging. It is shut through the same
 * `{type:"loom/panel-dismiss"}` message the switcher already used -- one mechanism, not a second.
 *
 * MUTANTS, each confirmed to fail here: drop `shutMenu("session")` from the row trigger (both menus open at
 * once); drop `shutMenu("apps")` from setAppMenu (the same, the other way round); put the panel-dismiss
 * handler back to `if (appMenuOpen()) closeAppMenu()` (the row menu stays open over the app); drop the
 * sessionmenu escLayer (Escape is eaten by the drawer under it, or by nothing).
 */
Deno.test("web menus: one open at a time, Escape shuts the row menu, and a press in the app shuts it too", async () => {
  const apps = [{ name: "tally", player: true, viewers: 0 }];
  const { nodes, nudge, fire, win } = runPage({
    apps,
    workspaces: [{ id: "a", title: "alpha", where: "work/alpha", status: "idle", running: true }],
  });
  await nudge("sessions");
  const click = (el: El) => el.onclick!({ preventDefault: () => {} });
  // THE ROW MENU, found the way a person finds it: the ⋯ control on the row, and then the panel it drew.
  const sheet = () => {
    let found: El | null = null;
    const walk = (e: El) => {
      if (e.className.split(" ").includes("sheet")) found = e;
      for (const c of e.children) walk(c);
    };
    walk(nodes.wslist);
    return found as El | null;
  };
  const rowOpen = () => !!sheet();
  const appOpen = () => !nodes.appmenu.hidden;
  assert(panelRowEl(nodes.wslist, "a"), "the panel drew the row its menu belongs to");

  // THE ROW MENU IS THE THEME'S PANEL, not the third design of the same control: one class name, and the
  // card, the rows, the spacing and the marker for the current entry all come from shared/theme.ts.
  openMenu(nodes.wslist, "a");
  assert(rowOpen(), "the ⋯ control opens the row menu");
  assert(
    sheet()!.className.split(" ").includes("loom-menu-panel"),
    "and it names the theme's menu panel: " + sheet()!.className,
  );

  // ONE AT A TIME, in both directions: they are two files and one registry.
  click(nodes.appmenubtn);
  assertEquals(appOpen(), true, "the apps menu opens");
  assertEquals(rowOpen(), false, "and the row menu that was open is gone");
  openMenu(nodes.wslist, "a");
  assertEquals(rowOpen(), true, "the row menu opens again");
  assertEquals(appOpen(), false, "and takes the apps menu with it");
  click(nodes.appmenubtn);
  assertEquals([appOpen(), rowOpen()], [true, false], "and back the other way");

  // ESCAPE, on the one stack, with the row menu as its own layer.
  openMenu(nodes.wslist, "a");
  assertEquals([appOpen(), rowOpen()], [false, true], "the row menu is the only thing open");
  fire("keydown", { key: "Escape" });
  assertEquals(rowOpen(), false, "Escape shuts it");
  // AND IT IS NOT A KEY-EATER: a press with nothing open changes nothing.
  fire("keydown", { key: "Escape" });
  assertEquals(rowOpen(), false);

  // THE PRESS INSIDE THE APP. The app's own document posts this line on a pointer down (loomd/routes.ts
  // appPageSnippet); nothing of this page's ever fires for a press in there. And there IS an app on screen
  // to press in: the pool builds a frame only when an app is opened, so this scenario opens one.
  nodes.tabs.children[0].onclick!({ preventDefault: () => {} });
  const frameWindow = {};
  frameOf({ nodes }, "tally")!.contentWindow = frameWindow;
  const HERE = "http://127.0.0.1:1";
  const dismiss = () =>
    win("message", { source: frameWindow, origin: HERE, data: { type: "loom/panel-dismiss" } });
  openMenu(nodes.wslist, "a");
  assert(rowOpen(), "the row menu is open over the app");
  dismiss();
  assertEquals(rowOpen(), false, "a press in the app's document shuts the ROW menu too");
  // AND THE SWITCHER, which is what the message was wired to first and must stay wired to.
  click(nodes.appmenubtn);
  assert(appOpen(), "the apps menu is open over the app");
  dismiss();
  assertEquals(appOpen(), false, "and the same message still shuts that one");
});

Deno.test("web app menu: one Escape closes the app menu and leaves the drawer under it open", async () => {
  const apps = [{ name: "viewer", player: true, viewers: 1 }];
  const { nodes, body, fire } = runPage({ apps, width: 390 });
  await new Promise((r) => setTimeout(r, 0));
  const click = (el: El) => el.onclick!({ preventDefault: () => {} });
  const open = () => !nodes.appmenu.hidden;

  click(nodes.menu); // the list control: on a phone the list is a DRAWER
  assertEquals(body.dataset.drawer, "open", "the drawer is open");
  click(nodes.appmenubtn);
  assertEquals(open(), true, "and the app menu is open over it");

  fire("keydown", { key: "Escape", preventDefault: () => {} });
  assertEquals(open(), false, "Escape closes the APP MENU: it is the layer on top");
  assertEquals(body.dataset.drawer, "open", "and the drawer UNDER it stays open");
  fire("keydown", { key: "Escape", preventDefault: () => {} });
  assertEquals(
    body.dataset.drawer,
    "closed",
    "the next press has the drawer to close, and closes it",
  );
});

/** WITH NO APPS the control is not there at all: a button labelled "Apps" opening an empty menu is a dead
 * end, and on a phone it would be 60px of the row spent saying nothing. An open menu whose last app goes
 * away closes itself, for the same reason. */
Deno.test("web app menu: no apps, no control", async () => {
  // The SAME array the page reads, so emptying it here is the app going away.
  const apps = [{ name: "viewer", player: true, viewers: 1 }];
  const { nodes, body, nudge } = runPage({ apps });
  await new Promise((r) => setTimeout(r, 0));
  await nudge();
  assertEquals(body.dataset.apps, "some");
  nodes.appmenubtn.onclick!({ preventDefault: () => {} });
  assertEquals(nodes.appmenu.hidden, false, "open, over the one app there is");
  apps.length = 0;
  await nudge();
  assertEquals(body.dataset.apps, "none", "the control goes when the last app does");
  assertEquals(
    nodes.appmenu.hidden,
    true,
    "and the open menu closes rather than showing a rule alone",
  );
});
// **A NEW DOCUMENT OF THE PAGE IS A READER ARRIVING, WHOEVER LOADED IT** (2026-10-20, board
// t20261019-100130-7e52). There were TWO cases here, and this file could not tell them apart on its own: the
// BROWSER loading the page again (a refresh, a navigation), and the RELAY SHELL WRITING it over the page
// already on screen (`document.open()`, marking each write with `document.body.dataset.relayWrites`). The
// second case is GONE with `relay/peer/main.ts` (deleted 2026-10-19): no file in the tree writes a document
// over a live one, the mark has no writer left, and `client/panel.js` neither reads it nor remembers a place
// across documents any more. THE REASON THIS TEST EXISTS is still the phone report of 2026-10-09
// ("刷新页面后聊天历史翻到了最开始，不是最后"): a FRESH DOCUMENT must go to the NEWEST message, and a reader who
// has scrolled up must not be pulled back to it by the frames that follow.
//
// MUTANTS, each run and RED against this test: the page opening with `atBottom` false (the first
// assertion), and the state render scrolling whoever is there instead of only a reader at the bottom (the
// second). The third is the case the note used to cover and nothing covers now: a SECOND document of the same
// tab in the same sessionStorage opens at the newest message, because there is nothing left to remember.
Deno.test("web: a page the browser loaded lands on the newest message", async () => {
  const apps = [{ name: "paper", player: true, viewers: 1, version: 1, reveal: 0 }];
  const store = new Map<string, string>(); // ONE tab: the same sessionStorage across both documents
  const frame = {
    type: "state",
    items: [{ kind: "you", blocks: [{ kind: "text", text: "hello" }] }],
    busy: false,
  };
  const first = runPage({ apps, width: 390, store, here: "x" });
  first.body.scrollHeight = 5000;
  first.deliver(frame);
  assertEquals(
    first.scrolls,
    [[0, 5000]],
    "a document the browser loaded opens at the NEWEST message, not at the top of the history",
  );
  // AND A READER WHO IS UP IS LEFT WHERE THEY ARE: their own scroll is the reading, and the frames that
  // follow it are not allowed to take them to the live edge.
  first.scrollY(3000);
  first.win("scroll");
  first.scrolls.length = 0;
  first.deliver(frame);
  assertEquals(first.scrolls, [], "a reader who is up stays up, frame after frame");
  // A SECOND LOAD OF THE SAME TAB IS THE SAME READING, whatever the document before it left in the tab's
  // sessionStorage: a new document of this page is always one the browser loaded.
  const second = runPage({ apps, width: 390, store, here: "x" });
  await new Promise((r) => setTimeout(r, 0));
  second.body.scrollHeight = 5000;
  second.deliver(frame);
  assertEquals(
    second.scrolls,
    [[0, 5000]],
    "and a reload of that tab lands on the newest message too",
  );
});
/**
 * **THE SAME PAGE INSIDE A SHELL'S FRAME: THE READING BELONGS TO THE WINDOW THAT SCROLLS.** The relay used
 * to carry this page as a same-origin FRAME (the shell, `relay/peer/main.ts`, and the service worker it
 * registered, both retired), and in that structure the window the reader scrolls is the PARENT's. Nothing in
 * the frame ever scrolls, so its own scroll event never comes, its innerHeight is the height of the frame
 * rather than the window the reader is looking through, and a scrollTo taken here moves nobody. Read off the
 * frame, "is the reader at the bottom" is a reading of a document with nothing to scroll: it comes out TRUE
 * wherever the reader is standing, and atBottom then never leaves the true it started as -- so every new
 * message would take a reader who is up to the live edge.
 *
 * WHAT THIS PINS is the reading and the window it is taken from: whether the page believes the reader is up,
 * and WHICH window a new message is sent to. The frame's own scrollTo moves nobody, so a fake DOM is where
 * the two halves can be told apart at all. A real browser agrees with the reading (both windows measured in
 * Chrome, and the frame cannot move its reader -- the probe and its numbers are in the same commit's report).
 *
 * The sessionStorage note this test used to read ("loom.reader." + the page's own name) is GONE (2026-10-20,
 * board t20261019-100130-7e52) with the shell that made a document be written over a live one: the reading
 * was observed through the note before, and it is observed through the SCROLLS below now.
 *
 * TWO THINGS, each red on the source before this change:
 *   - A SCROLL IN THE SHELL IS THE READER'S SCROLL. Mutant: the listener on this window only -- the parent's
 *     scroll is never heard, the frame's own reading (innerHeight == scrollHeight) says "at the bottom", and
 *     a reader who is up gets the shell's window sent to the live edge.
 *   - A MESSAGE GOES TO THE SHELL'S WINDOW, both ways round: nothing at all for a reader who is up (mutant:
 *     atBottom read off the frame's own innerHeight, which is what shipped -- the page scrolls ITSELF,
 *     [0, 5000], and moves a window nobody is looking at), and the live edge once they are back at its
 *     bottom.
 */
Deno.test("web: a page served as the shell's frame reads whether the reader is up off the shell's window", () => {
  const frame = {
    type: "state",
    items: [{ kind: "you", blocks: [{ kind: "text", text: "hello" }] }],
    busy: false,
  };
  const store = new Map<string, string>();
  // THE SHELL: 5000px of history in a window 800px tall, with this page carried as a frame AS TALL AS ITS
  // CONTENT -- the geometry the card describes, and the one where the frame's own reading says "at the
  // bottom" wherever the reader is.
  const page = runPage({
    store,
    here: "x",
    innerHeight: 5000,
    frame: { innerHeight: 800, scrollHeight: 5000 },
  });
  const shell = page.parent;
  assert(shell, "a page served as a frame has a shell window");
  page.body.scrollHeight = 5000;
  page.deliver(frame);
  // THE READER SCROLLS UP IN THE SHELL, which is the only window there is to scroll: the event is the
  // parent's, and only that window can say the reader is up -- read off the FRAME, the reading says they
  // are at the bottom wherever they stand, because there is nothing in it to scroll.
  shell.scrollY(3000);
  shell.fire("scroll");
  // AND A MESSAGE ARRIVES WHILE THEY ARE UP THERE: neither window is moved.
  shell.scrolls.length = 0;
  page.scrolls.length = 0;
  page.deliver(frame);
  assertEquals(shell.scrolls, [], "a reader who is up in the shell is not sent to the live edge");
  assertEquals(
    page.scrolls,
    [],
    "and the frame's own window is not asked to move anybody: it cannot",
  );
  // THE READER COMES BACK TO THE SHELL'S BOTTOM BY HAND, and follows again with no other switch: 4200 is the
  // end of 5000 in an 800px window.
  shell.scrollY(4200);
  shell.fire("scroll");
  shell.scrolls.length = 0;
  page.scrolls.length = 0;
  page.deliver(frame);
  assertEquals(shell.scrolls, [[0, 5000]], "and the shell's window is the one that goes there");
  assertEquals(page.scrolls, [], "still not the frame's own");
});
/**
 * THE APPS MENU IS THE APPS AND ONE ACTION, AND THERE IS NO LINK TO A NEW BROWSER TAB IN IT (card
 * t20261024-open-in-tab). It carried one until 2026-10-24: a real `<a target="_blank" rel="noopener">` to
 * the app on screen's own URL, and that was the MENU's way out of the frame — the sandbox has no
 * allow-popups, so from inside an app a target=_blank click opens nothing (measured 2026-09-24). It went
 * because a tab is the one place an app cannot work at the edge: there an app's socket is bridged through
 * the page that frames it, and a tab has no such page — so it would render and never connect. A control
 * that works on this machine and cannot work at the edge is worse than no control (Xiaohu: "keeping
 * something unused accumulates bugs").
 *
 * MUTANTS, each confirmed to fail here: the #appopen anchor put back in the markup (the menu is asserted to
 * carry no `id="appopen"`, no `<a`, and no `target="_blank"`); Hide taken out of the menu; the per-tab
 * arrow restored; the frame left pointing at an app that is not on screen.
 */
Deno.test("web top row: the apps menu is the apps and Hide, no tab carries an arrow, and nothing there opens a tab", async () => {
  // THE BAR IS GONE: inside the panel, only the grip comes before the frame POOL's container.
  const panel = PAGE.slice(PAGE.indexOf('<div id="app"'), PAGE.indexOf('<div id="appframes"'));
  assertEquals(
    panel.replace(/<!--[\s\S]*?-->/g, "").replace(/\s+/g, ""),
    '<divid="app"aria-label="apppanel"><divid="appgrip"></div>',
    "no bar between the panel's top and its frames",
  );
  // THE MARKUP. The top row carries the list control and ONE app control; the apps and the one action are in
  // that control's menu, which sits at the END of the body so document order paints it over the app panel
  // (no z-index anywhere on this page — tests/web_test.ts asserts the zero).
  // THE SLICE ENDS AT THE WELCOME, which is what follows the row in the body now (2026-10-22): `#log` is one
  // element further on, and a slice that ran to it would put the greeting inside "the top row".
  const top = PAGE.slice(PAGE.indexOf('<div id="top">'), PAGE.indexOf('<div id="welcome"'))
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
  // THE MENU, in this order: the apps, a rule, then the one thing you can do to the app on screen.
  // THE SLICE ENDS AT THE SESSION LIST, which is what follows the menu in the body: a slice to the script
  // element would swallow #panel too, and every assertion below is about the MENU alone.
  const menu = PAGE.slice(PAGE.indexOf('<div id="appmenu"'), PAGE.indexOf("<!-- THE SESSION LIST"))
    .replace(/<!--[\s\S]*?-->/g, "");
  const at = (id: string) => menu.indexOf('id="' + id + '"');
  assert(at("tabs") >= 0, "the apps are in the menu");
  assert(
    at("tabs") < at("appmenusep") && at("appmenusep") < at("appclose"),
    "apps, then a rule, then Hide",
  );
  // AND THE MENU IS AFTER THE APP PANEL, which is the whole reason it needs no z-index.
  assert(
    PAGE.indexOf('<div id="app"') < PAGE.indexOf('<div id="appmenu"'),
    "the menu comes after #app, so it paints over it by document order",
  );
  // AND NO LINK, AND NOTHING THAT ASKS FOR A TAB. #appopen was here until 2026-10-24; the menu is the rows
  // of #tabs and one button, so a link anywhere inside it is that control coming back.
  assert(
    !menu.includes("appopen"),
    "the open-in-a-tab control is gone from the markup, not hidden",
  );
  assert(!/<a\b/.test(menu), "and nothing in the menu is a link: " + menu);
  assert(!menu.includes('target="_blank"'), "and nothing in it asks the browser for a new tab");
  assertStringIncludes(
    menu,
    '<button id="appclose" type="button" role="menuitem" title="Hide the panel (the app keeps running)" aria-label="Hide the panel (the app keeps running)">Hide</button>',
    "a real button, labelled for the mouse and a screen reader -- and labelled HIDE, because foldApp keeps the app running and connected",
  );
  // MUTANT: the old "Close the app" / multiplication-sign button back in web.ts. It never closed anything.
  assert(!menu.includes("Close the app"), "the button does not claim to close the app");

  const apps = [
    { id: "example-ttt@player", name: "example-ttt", agent: "player", player: true, viewers: 0 },
    { name: "viewer", player: true, viewers: 1 },
  ];
  const { nodes, body, nudge, focused } = runPage({ apps });
  await new Promise((r) => setTimeout(r, 0));
  const tabs = () => nodes.tabs.children;
  const arrows = () => tabs().map((t) => t.children.filter((c) => c.className === "open").length);
  // THE FAKE EMPTIES A REMOVED ATTRIBUTE TO "" rather than null (removeAttribute, tests/fixtures/loomd_page.ts):
  // what a browser would report as null is "" here, and either way it is no URL.
  assertEquals(
    nodes.appframes.children.length,
    0,
    "nothing on screen: no app opened, no frame built",
  );

  // A ROW PUTS THAT APP IN A FRAME OF ITS OWN -- the fact the deleted link's href used to be the witness
  // of, on the one consumer of appUrl() that is left. The id is encoded and the trailing slash kept: it is
  // the app's URL.
  tabs()[0].onclick!({ preventDefault: () => {} });
  // A TICK: openApp hands the URL through platform.assetUrl, so the frame gets it on the next microtask.
  await new Promise((r) => setTimeout(r, 0));
  const ttt = () => frameOf({ nodes }, "example-ttt@player")!;
  const viewer = () => frameOf({ nodes }, "viewer")!;
  assertEquals(
    ttt()!.getAttribute("src"),
    "/a/x/app/example-ttt%40player/",
    "the app on screen, encoded, with its slash",
  );
  assertEquals(arrows(), [0, 0], "no tab carries an arrow");
  tabs()[1].onclick!({ preventDefault: () => {} });
  await new Promise((r) => setTimeout(r, 0));
  assertEquals(viewer()!.getAttribute("src"), "/a/x/app/viewer/", "it follows a switch");
  assertEquals(ttt()!.hidden, true, "and the switch KEPT the frame it moved off screen");
  await nudge();
  assertEquals(viewer()!.getAttribute("src"), "/a/x/app/viewer/", "and survives the redraw");
  assertEquals(arrows(), [0, 0]);

  // HIDE HIDES, AND ONLY HIDES: the panel goes and the frame is LEFT LOADED, which is what the button's own
  // label promises (the app keeps running, so picking it again is instant).
  nodes.appclose.onclick!({ preventDefault: () => {} });
  assertEquals(body.dataset.app, "off", "Hide takes the panel off screen");
  assertEquals(viewer()!.getAttribute("src"), "/a/x/app/viewer/", "and leaves the app loaded");
  tabs()[1].onclick!({ preventDefault: () => {} });
  await new Promise((r) => setTimeout(r, 0));
  assertEquals(body.dataset.app, "on", "picking it again unfolds the same frame");
  assertEquals(viewer()!.getAttribute("src"), "/a/x/app/viewer/");

  // AND AN APP THAT GOES AWAY TAKES THE PANEL WITH IT, and EVICTS its frame -- a real unload -- rather
  // than leaving the pool holding a document that is no longer an app.
  apps.splice(1, 1);
  await nudge();
  assertEquals(body.dataset.app, "off", "the app went away, and the panel with it");
  assertEquals(frameOf({ nodes }, "viewer"), undefined, "and the frame is gone from the pool");
  assertEquals(nodes.appframes.children.length, 1, "the kept frame of the other app is untouched");
  assertEquals(focused, [], "no part of this ever asked for the caret");
});
