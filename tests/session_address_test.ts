// A SESSION ADDRESS IS NEVER SPELLED FOR AN ID THAT IS NOT ONE (card t20261024-034422-d92f).
//
// WHAT WAS MEASURED. `client/platform.relay.js` `sessionAddress` was `"/s/" + encodeURIComponent(id)`, and
// `encodeURIComponent(undefined)` is the STRING "undefined": `/s/undefined` was answered 17 times in one day,
// 13 MobileSafari and 4 ChromeHeadless - a browser NAVIGATING to an address that names nothing. And the
// address is real: `/s/<anything>` is the relay client's DOCUMENT, deliberately blind to the id, and the
// machine is what says whether a session exists (`relay-s-address-is-a-page-not-a-key`; pinned in loom-hq's
// `apps/loom-hq/tests/relay_session_address_test.ts`). So the RELAY is not changed - the SPELLING is, at the
// one place that makes it.
//
// WHAT IS HELD HERE, each with the mutant that has to turn it red:
//   ① THE PLATFORM refuses an id that is not one, and spells a real one under its own server.
//      MUTANT: `return SESSION_PREFIX + id;` - the refusal and the percent-encoding both fail.
//   ② A ROW the machine sent without an id is DRAWN and is NOT A LINK: no `href` attribute at all, because
//      "" is a link to the page you are on and `/session/undefined` is the address this card is about.
//      MUTANT: `a.href = href;` unconditionally in `panelRow`.
//   ③ A PRESS on that row says so and moves nothing; and a SWITCH to an id with no address does the same.
//      MUTANT: `addressFor` answering `platform.sessionAddress(id)` whatever it is - the switch writes an
//      address and opens a session for nothing.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { runPage, settled, textOf } from "./fixtures/loombot_page.ts";

/**
 * THE RELAY PLATFORM, imported the way `tests/relay_app_frame_test.ts` imports it: the document's globals
 * first, because the module reads them at load, and no browser anywhere.
 */
async function relayPlatform(): Promise<{ sessionAddress: (id: unknown) => string }> {
  const g = globalThis as unknown as Record<string, unknown>;
  g.LOOM_ACCOUNT_ORIGIN = "https://account.test";
  g.LOOM_CAPS_DEVICES = false;
  Object.defineProperty(globalThis, "location", {
    value: {
      pathname: "/server/0123456789abcdef0123456789abcdef/session/20261002T033536",
      origin: "https://relay.test",
      host: "relay.test",
    },
    configurable: true,
  });
  Object.defineProperty(globalThis, "sessionStorage", {
    value: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    configurable: true,
  });
  return await import("../client/platform.relay.js") as unknown as {
    sessionAddress: (id: unknown) => string;
  };
}

Deno.test("relay: sessionAddress refuses an id that is not one, and spells a real id as it always did", async () => {
  const { sessionAddress } = await relayPlatform();
  // ① THE REFUSAL. The empty string is not an address, and it is what every caller checks for.
  assertEquals(sessionAddress(undefined), "", "a missing id is not an address");
  assertEquals(sessionAddress(null), "", "and neither is null");
  assertEquals(sessionAddress(""), "", "nor an empty id");
  assertEquals(sessionAddress(7), "", "nor a number a JSON answer happened to carry");
  // THE OLD SPELLING IS NAMED AS WELL AS EXCLUDED: this is the string the day of traffic was made of, and a
  // later edit that mints it again in another branch has to fail here.
  for (const id of [undefined, null, ""]) {
    assert(
      sessionAddress(id) !== "/s/undefined",
      "the old spelling is gone for " + JSON.stringify(id),
    );
  }
  // THE VALID CASE KEEPS ITS SHAPE AND GAINS THE MACHINE (card t20261031-194335-9947): the page is served at
  // `/server/<device>/...`, so the address one of its sessions has ON THIS HOME is under the same device - the
  // device is what the page learns from its address and from nowhere else, so an address that dropped it
  // would be an address to a page with no machine to dial. The id is still ENCODED.
  assertEquals(
    sessionAddress("20261002T033536"),
    "/server/0123456789abcdef0123456789abcdef/session/20261002T033536",
  );
  assertEquals(
    sessionAddress("a b/c"),
    "/server/0123456789abcdef0123456789abcdef/session/a%20b%2Fc",
    "the id is encoded, not interpolated raw",
  );
  // *** AND A PAGE THAT NAMES NO MACHINE SPELLS NOTHING AT ALL (2026-11-16). *** This used to answer
  // `/s/20261002T033536` - an address with no server in it, kept "for an address that is already in somebody's
  // history". The owner's rule is delete, never deprecate: that spelling names no machine, the relay stopped
  // answering it, and nothing mints it. The page says so in ONE place (this return), and every caller already
  // answers an empty address with its own sentence.
  Object.defineProperty(globalThis, "location", {
    value: { pathname: "/s/20261002T033536", origin: "https://relay.test", host: "relay.test" },
    configurable: true,
  });
  assertEquals(
    sessionAddress("20261002T033536"),
    "",
    "a page that names no machine has no address to give",
  );
});

/** A row as the machine's `/workspaces` answer carries one - id and all, or without one at all. */
function row(id: string | undefined, title: string, extra: Record<string, unknown> = {}) {
  return {
    ...(id === undefined ? {} : { id }),
    title,
    last: "",
    path: "/work/" + title.replace(/ /g, "-"),
    created: Date.parse("2026-10-01T09:15:00Z"),
    at: Date.parse("2026-10-01T10:00:00Z"),
    turns: 0,
    open: false,
    status: "closed",
    running: false,
    ...extra,
  };
}

Deno.test("web: a row the machine sent with no id is drawn, and it is not a link", async () => {
  const page = runPage({
    here: "api",
    workspaces: [
      row("api", "the parser", { open: true, status: "idle", running: true }),
      row(undefined, "the orphan"),
    ],
  });
  await settled();
  const list = page.nodes.wslist;
  const orphan = list.children.find((r) => textOf(r).includes("the orphan"));
  assert(orphan, "the row with no id is DRAWN, not dropped: " + textOf(list));
  assertStringIncludes(textOf(orphan), "the orphan", "and it still says which row it is");
  // ② THE ACTUAL VALUE, not "not undefined": there is no `href` attribute at all. "" would be a link to THIS
  // page, and "/session/undefined" is the address this card is about (both homes spell it that way since 2026-11-16;
  // it was "/a/undefined" on the machine and "/s/undefined" at the edge).
  const href = orphan.children[0].getAttribute("href");
  assertEquals(href, null, "a row with no address carries no href: " + JSON.stringify(href));
  // AND THE ROW WITH AN ID IS UNTOUCHED, so the guard is what changed and not the row.
  const real = list.children.find((r) => textOf(r).includes("the parser"));
  assert(real, "the row with an id is still drawn");
  // THE LINK IS THE `.blockmain` SLOT, NOT CHILD ZERO (2026-12-01): a row is a grid of slots - an optional state column
  // first - so the address is read off the link rather than off a position.
  const realLink = real.children.find((c) => c.className === "blockmain")!;
  assertEquals(realLink.getAttribute("href"), "/session/api", "and its address is its own");
});

/** A plain left press on a row's link, handed over exactly as a browser hands one. */
function press(
  page: ReturnType<typeof runPage>,
  link: { getAttribute: (k: string) => string | null },
) {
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
    target: { closest: () => link },
  });
  return prevented;
}

Deno.test("web: a press on a row with no address says so and moves nothing", async () => {
  const page = runPage({
    here: "api",
    workspaces: [
      row("api", "the parser", { open: true, status: "idle", running: true }),
      row(undefined, "the orphan"),
    ],
  });
  await settled();
  const list = page.nodes.wslist;
  const orphan = list.children.find((r) => textOf(r).includes("the orphan"))!;
  const sockets = page.sockets();
  // ③ THE PRESS. `new URL(null, ...)` is the path `/null`, so an unguarded handler navigates to a session id
  // nothing has; the page says why instead, and the reader is left where they were.
  assertEquals(press(page, orphan.children[0]), true, "the press is taken, not followed");
  await settled();
  assertEquals(page.address, [], "no address was written: " + JSON.stringify(page.address));
  assertEquals(page.sockets(), sockets, "and no session was opened");
  assertStringIncludes(textOf(page.nodes.composermsg), "no address", "and the page says why");
});

Deno.test("web: a switch to an id that has no address says so and moves nothing", async () => {
  const page = runPage({
    here: "api",
    workspaces: [row("api", "the parser", { open: true, status: "idle", running: true })],
  });
  await settled();
  const sockets = page.sockets();
  // THE IDS A PATH CAN STILL CARRY (`sessionAt` answers "" for `/session/`) and a machine's row can still bring.
  // A press cannot produce one any more - that is the panelRow guard above - so the switch is asked directly.
  page.page.switchTo(undefined);
  page.page.switchTo("");
  await settled();
  assertEquals(page.address, [], "nothing was pushed: " + JSON.stringify(page.address));
  assertEquals(page.sockets(), sockets, "and no socket was opened for it");
  assertStringIncludes(textOf(page.nodes.composermsg), "no address", "and the page says why");
  // AND THE VALID SWITCH IS UNTOUCHED: a real id still moves the page to its own address.
  page.page.switchTo("notes");
  await settled();
  assertEquals(
    page.address,
    [{ how: "pushState", url: "/session/notes" }],
    "a real id is still a switch",
  );
});
