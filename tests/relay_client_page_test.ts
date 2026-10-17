/**
 * THE CLIENT PAGE, RUN AS A BROWSER WOULD RUN IT, against the mock of the four paths and one socket
 * (`tests/fixtures/relay_client_fakes.ts`).
 *
 * THE CLAIM THIS FILE IS FOR is the page's SHAPE rather than its wiring, because Phase 1b's first cut is
 * the skeleton Phase 2 grows the vocabulary onto (loom-hq
 * `docs/pairing-account-binding-and-the-client-channel.md`, Phase 1b and Phase 2):
 *
 *   - ONE SNAPSHOT ON LOAD and ONE ON EVERY RECONNECT, and nothing in between;
 *   - NO POLL ANYWHERE - no interval is ever armed, and a page sitting on a live socket does nothing at
 *     all while the clock runs;
 *   - EVERY RENDER IS DRAWN FROM THE SNAPSHOT - an event says LOOK, and a fact carried in one never
 *     reaches the screen (1.6's constraint, which is what makes a lost event cost a late refresh rather
 *     than a wrong screen);
 *   - and §1.6's worked example, which is the case where that constraint bites: a lease REVOKED WHILE THE
 *     PAGE WAS CLOSED is learned from the next snapshot, with no event and no frame of any kind.
 *
 * WHAT WOULD MAKE A GREEN RUN MEAN NOTHING, said here so it can be checked: if the rig drove anything
 * other than the page's own shipped bytes, these tests would be about the rig. `scriptOf` extracts the one
 * inline script out of `relay/worker/assets/client/index.html`, and the fake document, socket, clock and
 * storage are injected as parameters of `new Function` - so the page cannot see anything the rig did not
 * hand it, and no test can leak into another.
 */
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import {
  bootPage,
  CLIENT_PAGE,
  clientLease,
  clientPageHtml,
  liveLease,
  mockRelay,
  scriptOf,
  settle,
  spentLease,
} from "./fixtures/relay_client_fakes.ts";
import { RELAY_SUBPROTOCOL } from "../relay/protocol.ts";
import { CLIENT_PREFIX, LEASE_VERSION } from "../relay/lease.ts";
import { CLIENT_SOCKET_PATH } from "../relay/worker/routing.ts";

Deno.test("the page is ONE file, under the relay's own assets, with no worker and no second request", async () => {
  // WHERE IT LIVES IS NOT A PREFERENCE: the relay serves its own files out of the directory
  // `wrangler.toml` names (`[assets] directory`), read back through `env.ASSETS` (`relay/worker/index.ts`).
  // A page anywhere else would be a third place to look.
  const toml = await Deno.readTextFile(new URL("../relay/worker/wrangler.toml", import.meta.url));
  const directory = /^directory = "\.\/([^"]+)"$/m.exec(toml)?.[1];
  assert(directory !== undefined, "wrangler.toml names no assets directory");
  const looked = new URL("../relay/worker/" + directory + "/", import.meta.url).pathname;
  assert(
    CLIENT_PAGE.pathname.startsWith(looked),
    "the page is not where the relay's asset layer looks: " + CLIENT_PAGE.pathname,
  );
  const html = await clientPageHtml();
  // ONE SCRIPT, INLINE - `scriptOf` throws on a second one - and NOTHING THAT ASKS FOR ANYTHING ELSE. A
  // service worker is absent by design (the socket is the push channel), and so is every `<link>` and
  // every `import`: a page whose boot path is one request cannot die of a missing file.
  scriptOf(html);
  for (const forbidden of ["serviceWorker", "<script src", "<link", "import("]) {
    assert(!html.includes(forbidden), "the client page must not carry " + forbidden);
  }
});

Deno.test("the page's copies of the relay's own names are the relay's own", async () => {
  // THE PAGE IS SERVED AS BYTES AND CAN IMPORT NOTHING, so the three names it needs are copies: the two its
  // handshake is spelled with, and THE ADDRESS IT DIALS. This is what stops a copy drifting away from the
  // file that owns it - and it fails the moment either module moves a prefix, or the edge renames the socket
  // (`relay/worker/routing.ts` `CLIENT_SOCKET_PATH`: the path `relay/worker/index.ts` admits on a lease and
  // the object accepts as a browser).
  const script = scriptOf(await clientPageHtml());
  const literal = (name: string) => new RegExp("const " + name + ' = "([^"]*)"').exec(script)?.[1];
  assertEquals(literal("WIRE_PROTOCOL"), RELAY_SUBPROTOCOL);
  assertEquals(literal("LEASE_PREFIX"), CLIENT_PREFIX);
  assertEquals(literal("LEASE_VERSION"), LEASE_VERSION);
  assertEquals(literal("SOCKET_PATH"), CLIENT_SOCKET_PATH);
  // AND IT IS A PATH RATHER THAN AN ADDRESS: dialling at its own origin is the whole of what same-origin means
  // here, and a page that spelled a host would be dialling somebody else's relay.
  assert(literal("SOCKET_PATH")?.startsWith("/") === true);
});

Deno.test("ONE SNAPSHOT ON LOAD: the two reads the page draws, and the snapshot is what it draws", async () => {
  const page = await bootPage();
  assertEquals(page.asked(), ["GET /sessions", "GET /provider"]);
  // THE SOCKET IT DIALED AT BOOT, and opening it is not a second snapshot: the load's round has already
  // been taken.
  page.socket().open();
  await settle();
  assertEquals(page.asked(), ["GET /sessions", "GET /provider"]);
  // AND THE STATE THE SNAPSHOT CARRIED IS ON THE SCREEN.
  assertStringIncludes(page.node("provider").textContent, "anthropic:claude-a");
  assertEquals(page.node("empty").hidden, false);
});

Deno.test("NO POLL: no interval is armed, and a connected page does nothing while the clock runs", async () => {
  const page = await bootPage();
  page.socket().open();
  await settle();
  const asked = page.asked().length;
  assertEquals(
    page.timers.intervals,
    [],
    "the page armed an interval: that is the poll this design drops",
  );
  // NOTHING IS WAITING, EITHER: a connected page holds no timer at all.
  assertEquals(page.timers.pending(), 0);
  page.timers.advance(10 * 60 * 1000);
  await settle();
  assertEquals(
    page.asked().length,
    asked,
    "the page asked for something while nothing had changed",
  );
  assertEquals(page.timers.pending(), 0);
});

Deno.test("ONE SNAPSHOT ON EVERY RECONNECT, and none while the socket is up", async () => {
  const page = await bootPage();
  page.socket(0).open();
  await settle();
  assertEquals(page.asked().length, 2);
  // THE RELAY GOES AWAY. The page holds exactly one timer now, and it is the reconnect's delay.
  page.socket(0).drop();
  assertEquals(page.timers.pending(), 1);
  await settle();
  assertEquals(page.asked().length, 2, "a drop is not a reason to ask: the reconnect is");
  page.timers.advance(60 * 1000);
  assertEquals(page.relay.sockets.length, 2, "the page did not dial again");
  assertEquals(
    page.asked().length,
    2,
    "a dial is not a connection: the snapshot waits for the socket",
  );
  page.socket(1).open();
  await settle();
  assertEquals(page.asked(), [
    "GET /sessions",
    "GET /provider",
    "GET /sessions",
    "GET /provider",
  ]);
  page.timers.advance(60 * 60 * 1000);
  await settle();
  assertEquals(page.asked().length, 4, "a connected page asks for nothing on a clock");
});

Deno.test("AN EVENT SAYS 'LOOK': nothing it carries is drawn, and the snapshot is", async () => {
  const page = await bootPage();
  page.socket(0).open();
  await settle();
  page.relay.addSession("fix the flaky test");
  // THE FAR END IS HELD, so the event arrives while the round it causes is still in flight. Nothing the
  // EVENT carried may be on the screen at any point - not while the round is in flight, and not after.
  page.relay.hold();
  page.socket(0).tell({
    event: "sessions",
    sessions: [{ id: "ghost", title: "a session that never existed" }],
  });
  await settle();
  assert(
    !page.node("sessions").textContent.includes("a session that never existed"),
    "the page drew a session out of an event, which is exactly what 1.6 forbids",
  );
  assertStringIncludes(page.node("link").textContent, "sessions");
  page.relay.release();
  await settle();
  // WHAT THE SNAPSHOT SAYS IS WHAT IS ON THE SCREEN.
  assertStringIncludes(page.node("sessions").textContent, "fix the flaky test");
  assert(!page.node("sessions").textContent.includes("a session that never existed"));
});

Deno.test("A BURST OF EVENTS IS ONE LOOK: an event during a round costs one more round, not one round each", async () => {
  const page = await bootPage();
  page.socket(0).open();
  await settle();
  const before = page.asked().length;
  page.relay.hold();
  page.socket(0).tell({ event: "sessions" });
  page.socket(0).tell({ event: "sessions" });
  page.socket(0).tell({ event: "sessions" });
  await settle();
  assertEquals(page.asked().length - before, 2, "three events started three rounds");
  page.relay.release();
  await settle();
  assertEquals(
    page.asked().length - before,
    4,
    "the look that arrived mid-round was not spent on exactly one more round",
  );
});

Deno.test("THE ONE ACTION IS POST /sessions, and the row it makes arrives from the next snapshot", async () => {
  const page = await bootPage();
  page.socket(0).open();
  await settle();
  // A REQUEST THAT SAYS NOTHING IS NOT A REQUEST.
  page.node("text").value = "   ";
  page.node("new").fire("submit");
  await settle();
  assertEquals(page.asked().length, 2);
  page.node("text").value = "add the client page";
  page.node("new").fire("submit");
  await settle();
  assertEquals(page.asked().slice(2), ["POST /sessions", "GET /sessions", "GET /provider"]);
  assertStringIncludes(page.node("sessions").textContent, "add the client page");
  assertEquals(page.node("text").value, "");
  // AND IT IS THE SNAPSHOT THAT DREW THE ROW: the POST's own answer named an id and nothing else, so a
  // page that skipped the snapshot would show nothing here.
  assert(page.relay.sessions.length === 1);
});

Deno.test("1.6's WORKED EXAMPLE: a lease that ran out while the page was closed takes the action away", async () => {
  const page = await bootPage({ lease: liveLease("one-tab") });
  page.socket(0).open();
  await settle();
  assertEquals(
    page.node("start").disabled,
    false,
    "a live lease means the one action is available",
  );
  page.socket(0).drop();
  // THE ACCOUNT REVOKES THIS CLIENT AND SENDS NOTHING - and what that becomes for a page is a lease whose
  // `exp` has passed, because the account renews what it still believes in and simply stops renewing what it
  // has revoked. THERE IS NO MESSAGE AND NO LOOKUP: the next reconnect finds it in the credential the page is
  // already holding.
  page.storage.set("loom.client.lease", spentLease("one-tab"));
  page.timers.advance(60 * 1000);
  page.socket(1).open();
  await settle();
  assertEquals(
    page.socket(1).sent,
    [],
    "an event arrived after all: this test is about its absence",
  );
  assertStringIncludes(page.node("lease").textContent, "run out");
  assertEquals(page.node("lease").hidden, false);
  assertEquals(
    page.node("start").disabled,
    true,
    "a lease that is over must not leave the action open",
  );
  // AND THE SNAPSHOT WAS TAKEN ALL THE SAME: the page is entitled to ask, and what it draws is what it has.
  assertEquals(page.asked().length, 4);
});

Deno.test("THE ENTITLEMENT IS THE CREDENTIAL, NOT A FIELD: the same snapshots, two different answers", async () => {
  // THIS IS THE SHAPE 1.6 FORCED, AND THIS TEST IS WHY IT CANNOT QUIETLY COME BACK: not one answer from the
  // relay changes between the two halves, and the page's verdict does.
  const page = await bootPage({ lease: liveLease("one-tab") });
  page.socket(0).open();
  await settle();
  assertEquals(page.node("lease").hidden, true);
  assertEquals(page.node("start").disabled, false);
  // THE CREDENTIAL GOES, THE STATE DOES NOT.
  page.storage.set("loom.client.lease", spentLease("one-tab"));
  page.relay.addSession("something happened");
  page.socket(0).tell({ event: "sessions" });
  await settle();
  assertEquals(page.node("sessions").children.length, 1, "the snapshot was taken and drawn");
  assertEquals(page.node("lease").hidden, false, "and the entitlement came from the credential");
  assertEquals(page.node("start").disabled, true);
});

Deno.test("THE LEASE RIDES THE HANDSHAKE, and a browser holding the wrong thing dials nothing", async () => {
  const held = clientLease({ exp: Date.now() + 15 * 60 * 1000, clientId: "one-tab" });
  const page = await bootPage({ lease: held });
  assertEquals(page.socket(0).url, "/client/ws");
  assertEquals(page.socket(0).protocols, [RELAY_SUBPROTOCOL, held]);
  // A PHONE'S CREDENTIAL IS NOT A CLIENT'S LEASE (Phase 3's split), and a page that picked one up must not
  // offer it: §5 names this as the sign that a page reached for the old credential rather than its own.
  const wrong = await bootPage({ lease: "loom-credential-from-the-old-page" });
  assertEquals(wrong.relay.sockets.length, 0);
  assertEquals(wrong.asked(), []);
  assertStringIncludes(wrong.node("link").textContent, "no client lease");
  assertEquals(wrong.node("start").disabled, true);
  // AND NEITHER DOES A PAGE WITH NOTHING IN IT.
  const bare = await bootPage({ lease: null });
  assertEquals(bare.relay.sockets.length, 0);
  assertEquals(bare.asked(), []);
});

Deno.test("THE MOCK IS THE CLIENT'S INVENTORY: four paths and nothing else", async () => {
  const relay = mockRelay();
  const get = async (path: string) => await (await relay.fetch(path)).json();
  const post = async (path: string, body: unknown) =>
    await relay.fetch(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  // POST /sessions makes a session, and GET /sessions is where a later round finds it.
  assertEquals((await (await post("/sessions", { text: "one" })).json()).ok, true);
  // THE LIST ITSELF, and no lease beside it: the entitlement is the credential, never a field.
  const list = await get("/sessions");
  assertEquals(Array.isArray(list), true);
  assertEquals(list.length, 1);
  // POST /a/<id>/rename renames it - empty clears the name back to the session's own.
  assertEquals((await (await post("/a/s-1/rename", { name: "renamed" })).json()).name, "renamed");
  assertEquals((await (await post("/a/s-1/rename", { name: "" })).json()).name, "one");
  // POST /provider moves the spec a new session would be built with.
  await post("/provider", { spec: "openai:gpt-x" });
  assertEquals((await get("/provider")).running.spec, "openai:gpt-x");
  // POST /close is the machine's loomd going away, which is what the route is today.
  await post("/close", {});
  assertEquals(relay.closed, true);
  // AND NOTHING ELSE, because a mock fatter than the inventory is a second place the vocabulary is decided.
  for (const path of ["/devices", "/slots", "/provider/key", "/a/s-1/stop", "/a/s-1/model"]) {
    assertEquals((await relay.fetch(path)).status, 404, path + " is not in the client's inventory");
  }
});
