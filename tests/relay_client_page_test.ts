/**
 * THE CLIENT'S PAGE, RUN AS A BROWSER WOULD RUN IT: THE BUILT BYTES, a fake document, and a REAL FAR END.
 *
 * WHAT CHANGED HERE, because this file is where the page swap is visible. The old rig took the one inline
 * script out of a HAND-WRITTEN asset and ran it with `new Function` against a mock relay: a mock of the four
 * paths, and a fake socket that pushed whatever a test told it to. The page was real and its far end was not -
 * and the transport it now ships on (`relay/peer/client.ts`) was not in the picture at all, which is exactly
 * the seam the swap closes. Now:
 *
 *   - the bytes are the BUILT document (`relay/peer/build.ts` writes
 *     `relay/worker/assets/client/index.html` from `relay/peer/client_page.ts`), so a green run is a claim
 *     about what ships;
 *   - the far end is a REAL `deviceSessions()` session behind `Pipe`, the machine's own door (`loopbackDoor` +
 *     `StreamDoor`, stamp included) and a stand-in loomd answering loomd's own paths, its own `/client/ws`
 *     upgrade among them - so the handshake, the sealed frames, the stream grammar, the two admissions and the
 *     two events are the real ones.
 *
 * THE CLAIMS THIS FILE IS FOR, unchanged from Phase 1b's first cut - the same claims, on the shipped bytes:
 *
 *   - ONE SNAPSHOT ON LOAD and ONE ON EVERY RECONNECT, and nothing in between;
 *   - NO POLL ANYWHERE - no interval is ever armed, and a page sitting on a live link asks the far end
 *     nothing while the clock runs;
 *   - EVERY RENDER IS DRAWN FROM THE SNAPSHOT - an event says LOOK, and a fact carried in one never reaches
 *     the screen (1.6's constraint, which is what makes a lost event cost a late refresh rather than a wrong
 *     screen);
 *   - and §1.6's worked example, which is the case where that constraint bites: a lease REVOKED WHILE THE PAGE
 *     WAS CLOSED is learned from the next snapshot, with no event and no frame of any kind.
 *
 * WHAT WOULD MAKE A GREEN RUN MEAN NOTHING, said here so it can be checked: if the rig drove anything other
 * than the shipped bytes, these tests would be about the rig. `scriptOf` extracts the one inline script out of
 * the BUILT document, and the document, the socket, the clock and the storage are injected as parameters of
 * `new Function` - so the page cannot see anything the rig did not hand it, and no test can leak into another.
 */
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { RELAY_SUBPROTOCOL } from "../relay/protocol.ts";
import { clientSocketUrl } from "../relay/peer/client.ts";
import { CLIENT_SOCKET_PATH } from "../relay/worker/routing.ts";
import {
  bootPage,
  CLIENT_PAGE,
  clientLease,
  clientPageHtml,
  liveLease,
  PAGE_ORIGIN,
  type PageRig,
  scriptOf,
  settle,
  spentLease,
  STAMP,
} from "./fixtures/relay_client_fakes.ts";

/**
 * THE PAGE UP AND CONNECTED: one second of its own clock, and the link is read. Nothing on this page happens
 * before a tick - the transport is driven by the caller, exactly as the phone's page drives it - so every test
 * that wants a screen starts here.
 */
async function online(rig: PageRig): Promise<PageRig> {
  await rig.everySecond();
  assert(await rig.until(() => rig.connected()), "the page never reached the machine");
  assert(await rig.until(() => rig.asked().length >= 2), "the page never took its snapshot");
  return rig;
}

Deno.test("page: it is ONE built file, under the relay's own assets, with no worker and no second request", async () => {
  // WHERE IT LIVES IS NOT A PREFERENCE: the relay serves its own files out of the directory `wrangler.toml`
  // names (`[assets] directory`), read back through `env.ASSETS` (`relay/worker/index.ts`). A page anywhere
  // else would be a third place to look.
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
  // service worker is absent by design (the socket is the push channel), and so is every `<link>` and every
  // `import`: a page whose boot path is one request cannot die of a missing file.
  scriptOf(html);
  for (const forbidden of ["serviceWorker", "<script src", "<link", "import("]) {
    assert(!html.includes(forbidden), "the client page must not carry " + forbidden);
  }
});

Deno.test("page: its reads and its one action arrive at the MACHINE'S OWN PATHS, carrying the door's mark", async () => {
  // THE SWAP'S OWN CLAIM, and it is the one the hand-written page could not make: every call this page makes
  // is a STREAM on the peer session (`relay/peer/client.ts`), the path is loomd's own (the `/d/<id>` prefix is
  // the RELAY's shape and appears nowhere below it), and what admits the request at the far end is the mark
  // the machine's own door wrote - the one header loomd's guard reads (`loomd/auth.ts` `viaRelay`).
  const rig = await bootPage();
  try {
    await online(rig);
    assertEquals(rig.asked(), ["GET /sessions", "GET /provider"]);
    for (const request of rig.machine.seen) {
      assertEquals(request.stamp, STAMP, "a request reached the machine without the door's mark");
      assert(!request.path.startsWith("/d/"), "a relay path reached the machine: " + request.path);
    }
    // AND THE DIAL IS THE TRANSPORT'S OWN ADDRESS: the path the edge admits (`routing.ts`), at the origin the
    // page was served from - which is what makes the handshake same-origin, and is why the page holds no copy
    // of that path any more (it imports the module that owns it).
    assertEquals(rig.pipe.dials[0], clientSocketUrl(PAGE_ORIGIN));
    assert(
      rig.pipe.dials[0].endsWith(CLIENT_SOCKET_PATH),
      "the page dialled something that is not the edge's path: " + rig.pipe.dials[0],
    );
  } finally {
    await rig.close();
  }
});

Deno.test("page: ONE SNAPSHOT ON LOAD, and a connected page asks the far end nothing on a clock", async () => {
  const rig = await bootPage();
  try {
    await online(rig);
    assertEquals(rig.asked().length, 2, "the load's snapshot is one round of the two reads");
    assertEquals(
      rig.timers.intervals.length,
      0,
      "the page armed an interval: that is the poll this design drops",
    );
    // AND THE ONE TIMER IT HOLDS IS THE TICK, which is the transport's heartbeat and not a poll: the session's
    // liveness, its idle timeout and its retry schedule all need driving, and the page's clock is the only one
    // there is (`client.ts` `tick`, the phone's contract). Ten minutes of it asks the far end NOTHING.
    assertEquals(rig.timers.pending(), 1, "a connected page holds the tick and nothing else");
    const asked = rig.asked().length;
    rig.timers.advance(10 * 60 * 1000);
    await settle();
    assertEquals(
      rig.asked().length,
      asked,
      "the page asked for something while nothing had changed",
    );
  } finally {
    await rig.close();
  }
});

Deno.test("page: ONE SNAPSHOT ON EVERY RECONNECT, and none while the link is up", async () => {
  const rig = await bootPage();
  try {
    await online(rig);
    assertEquals(rig.asked().length, 2);
    // THE RELAY GOES AWAY. The reconnect is the TRANSPORT's now - its own backoff, ticked by the page's second
    // - and what the page keeps is the sentence, which is the only thing a person can see.
    rig.pipe.drop();
    await rig.everySecond();
    assertStringIncludes(rig.node("link").textContent, "reconnecting");
    assertEquals(rig.asked().length, 2, "a drop is not a reason to ask: the reconnect is");
    // THE BACKOFF IS A REAL CLOCK (`Date.now` under a page), so this waits rather than advancing anything.
    assert(await rig.until(() => rig.machine.accepted >= 2), "the page never dialled again");
    assert(await rig.until(() => rig.asked().length >= 4), "the reconnect took no snapshot");
    assertEquals(rig.asked(), [
      "GET /sessions",
      "GET /provider",
      "GET /sessions",
      "GET /provider",
    ]);
    rig.timers.advance(60 * 60 * 1000);
    await settle();
    assertEquals(rig.asked().length, 4, "a connected page asks for nothing on a clock");
  } finally {
    await rig.close();
  }
});

Deno.test("page: AN EVENT SAYS 'LOOK': nothing it carries is drawn, and the snapshot is", async () => {
  const rig = await bootPage();
  try {
    await online(rig);
    rig.machine.addSession("fix the flaky test");
    // THE MACHINE IS HELD FIRST, so the round the nudge causes is still in flight when a SECOND frame arrives
    // carrying state. Nothing the EVENT carried may be on the screen at any point - not while the round is in
    // flight, and not after.
    rig.machine.hold();
    rig.machine.tell({ event: "sessions" });
    rig.machine.tell({
      event: "sessions",
      sessions: [{ id: "ghost", title: "a session that never existed" }],
    });
    assert(await rig.until(() => rig.asked().length > 2, 2_000), "the event started no round");
    assert(
      !rig.node("sessions").textContent.includes("a session that never existed"),
      "the page drew a session out of an event, which is exactly what 1.6 forbids",
    );
    assertStringIncludes(rig.node("link").textContent, "sessions");
    rig.machine.release();
    assert(
      await rig.until(() => rig.node("sessions").textContent.includes("fix the flaky test")),
      "the snapshot never landed",
    );
    assert(!rig.node("sessions").textContent.includes("a session that never existed"));
  } finally {
    await rig.close();
  }
});

Deno.test("page: A BURST OF EVENTS IS ONE LOOK: an event during a round costs one more round, not one each", async () => {
  const rig = await bootPage();
  try {
    await online(rig);
    const before = rig.asked().length;
    rig.machine.hold();
    rig.machine.tell({ event: "sessions" });
    rig.machine.tell({ event: "sessions" });
    rig.machine.tell({ event: "sessions" });
    assert(await rig.until(() => rig.asked().length - before >= 2, 2_000));
    assertEquals(rig.asked().length - before, 2, "three events started three rounds");
    rig.machine.release();
    assert(
      await rig.until(() => rig.asked().length - before === 4),
      "the look was not spent on one more round",
    );
  } finally {
    await rig.close();
  }
});

Deno.test("page: THE ONE ACTION IS POST /sessions, and the row it makes arrives from the next snapshot", async () => {
  const rig = await bootPage();
  try {
    await online(rig);
    // A REQUEST THAT SAYS NOTHING IS NOT A REQUEST.
    rig.node("text").value = "   ";
    rig.node("new").fire("submit");
    await settle();
    assertEquals(rig.asked().length, 2);
    rig.node("text").value = "add the client page";
    rig.node("new").fire("submit");
    // WAIT FOR THE SCREEN RATHER THAN FOR THE REQUESTS: what the machine saw is not yet what the page drew, and
    // an assertion that reads the screen has to wait for the two reads to have come back and been drawn.
    assert(
      await rig.until(() => rig.node("sessions").textContent.includes("add the client page")),
      "the row never reached the screen",
    );
    assertEquals(rig.asked().slice(2), ["POST /sessions", "GET /sessions", "GET /provider"]);
    assertEquals(rig.node("text").value, "");
    // AND IT IS THE SNAPSHOT THAT DREW THE ROW: the POST's own answer named an id and nothing else, so a page
    // that skipped the snapshot would show nothing here.
    assertEquals(rig.machine.sessions.length, 1);
  } finally {
    await rig.close();
  }
});

Deno.test("page: 1.6's WORKED EXAMPLE: a lease that ran out while the page was closed takes the action away", async () => {
  const rig = await bootPage({ lease: liveLease("one-tab") });
  try {
    await online(rig);
    assertEquals(
      rig.node("start").disabled,
      false,
      "a live lease means the one action is available",
    );
    rig.pipe.drop();
    // THE ACCOUNT REVOKES THIS CLIENT AND SENDS NOTHING - and what that becomes for a page is a lease whose
    // `exp` has passed, because the account renews what it still believes in and simply stops renewing what it
    // has revoked. THERE IS NO MESSAGE AND NO LOOKUP: the next reconnect finds it in the credential the page is
    // already holding.
    rig.storage.set("loom.client.lease", spentLease("one-tab"));
    assert(await rig.until(() => rig.machine.accepted >= 2), "the page never reconnected");
    assert(await rig.until(() => rig.asked().length >= 4), "the reconnect took no snapshot");
    // THE SCREEN IS THE SNAPSHOT DRAWN, so the banner appears when the reconnect's round lands rather than when
    // its requests leave: waiting for the requests alone is a race the parallel suite loses.
    assert(await rig.until(() => rig.node("lease").hidden === false), "the banner never appeared");
    assertStringIncludes(rig.node("lease").textContent, "run out");
    assertEquals(rig.node("lease").hidden, false);
    assertEquals(
      rig.node("start").disabled,
      true,
      "a lease that is over must not leave the action open",
    );
    // AND THE SNAPSHOT WAS TAKEN ALL THE SAME: the page is entitled to ask, and what it draws is what it has.
    assertEquals(rig.asked().length, 4);
  } finally {
    await rig.close();
  }
});

Deno.test("page: THE ENTITLEMENT IS THE CREDENTIAL, NOT A FIELD: the same snapshots, two different answers", async () => {
  // THIS IS THE SHAPE 1.6 FORCED, AND THIS TEST IS WHY IT CANNOT QUIETLY COME BACK: not one answer from the
  // machine changes between the two halves, and the page's verdict does.
  const rig = await bootPage({ lease: liveLease("one-tab") });
  try {
    await online(rig);
    assertEquals(rig.node("lease").hidden, true);
    assertEquals(rig.node("start").disabled, false);
    // THE CREDENTIAL GOES, THE STATE DOES NOT.
    rig.storage.set("loom.client.lease", spentLease("one-tab"));
    rig.machine.addSession("something happened");
    rig.machine.tell({ event: "sessions" });
    assert(await rig.until(() => rig.node("sessions").children.length === 1, 2_000));
    assertEquals(rig.node("lease").hidden, false, "and the entitlement came from the credential");
    assertEquals(rig.node("start").disabled, true);
  } finally {
    await rig.close();
  }
});

Deno.test("page: THE LEASE RIDES THE HANDSHAKE, and a browser holding the wrong thing dials nothing", async () => {
  const held = clientLease({ exp: Date.now() + 15 * 60 * 1000, clientId: "one-tab" });
  const rig = await bootPage({ lease: held });
  try {
    await online(rig);
    // THE CREDENTIAL IS OFFERED WHERE A BROWSER CAN OFFER ONE: as the second subprotocol of the handshake
    // (`admission.ts` `clientLeaseProtocols`), beside the relay's own wire.
    assertEquals(rig.pipe.protocols[0], [RELAY_SUBPROTOCOL, held]);
    assertEquals(rig.pipe.dials[0], clientSocketUrl(PAGE_ORIGIN));
  } finally {
    await rig.close();
  }
  // A PHONE'S CREDENTIAL IS NOT A CLIENT'S LEASE (Phase 3's split), and a page that picked one up must not
  // offer it: §5 names this as the sign that a page reached for the old credential rather than its own.
  const wrong = await bootPage({ lease: "loom-credential-from-the-old-page" });
  try {
    assertEquals(wrong.pipe.dials.length, 0);
    assertEquals(wrong.asked(), []);
    assertStringIncludes(wrong.node("link").textContent, "no client lease");
    assertEquals(wrong.node("start").disabled, true);
    // AND NOTHING IS EVEN WAITING: a page with nothing to present holds no timer at all.
    assertEquals(wrong.timers.pending(), 0);
  } finally {
    await wrong.close();
  }
  // AND NEITHER DOES A PAGE WITH NOTHING IN IT.
  const bare = await bootPage({ lease: null });
  try {
    assertEquals(bare.pipe.dials.length, 0);
    assertEquals(bare.asked(), []);
  } finally {
    await bare.close();
  }
});

Deno.test("page: the STAND-IN IS THE CLIENT'S INVENTORY: four paths and nothing else", async () => {
  // The stand-in is the machine, and a machine fatter than the client's inventory is a second place the
  // vocabulary is decided - so it answers the four, and refuses everything else.
  const rig = await bootPage();
  try {
    const get = async (path: string) => await (await rig.machine.fetch(path)).json();
    const post = async (path: string, body: unknown) =>
      await rig.machine.fetch(path, {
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
    assertEquals(rig.machine.closed, true);
    // AND NOTHING ELSE, because a stand-in fatter than the inventory is a second place the vocabulary is
    // decided. THIS LIST IS THE CLIENT'S INVENTORY AND NOT LOOMD'S ROUTE TABLE, which is why `/provider/key`
    // is still in it although the route itself was DELETED on 2026-10-17 (`loomd/provider_api.ts`: it had no
    // caller anywhere). What is asserted here is that the page never asks for it - the path that no longer
    // exists is the strongest case of that, not a stale entry.
    for (const path of ["/devices", "/slots", "/provider/key", "/a/s-1/stop", "/a/s-1/model"]) {
      assertEquals(
        (await rig.machine.fetch(path)).status,
        404,
        path + " is not in the client's inventory",
      );
    }
  } finally {
    await rig.close();
  }
});
