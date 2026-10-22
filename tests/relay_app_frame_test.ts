// THE AGREEMENT THAT MAKES AN APP FRAME A REAL ADDRESS, HELD IN TWO PLACES THAT MUST NOT DRIFT.
//
// `client/platform.relay.js` `appFrameAddress` builds `/d/<device>` + the machine's own app path, and the
// service worker (`relay/peer/sw_source.ts`) takes the `/d/<device>` back off and carries the rest to the
// machine. Two regexes, one address, and NOTHING RUNS BOTH OF THEM: the page is in a browser and the worker is
// in a worker, so a test is the only place the pair can be tried against each other (card
// t20261022-032133-ed06, and the same reason `tests/client_renewal_gate_test.ts` exists for `renewalGuard`).
import { assert, assertEquals } from "@std/assert";
import { CARRIED_FRAME, PATIENCE_MS, SERVICE_WORKER_PATH } from "../relay/peer/sw_source.ts";

const DEVICE = "0123456789abcdef0123456789abcdef";
const SESSION = "20261002T033536";

/**
 * THE PAGE, IMPORTED THE WAY `tests/upload_across_refresh_test.ts` imports it: the document's globals first,
 * because the module reads them at load, and no page is ever run by `deno test`.
 */
async function platform(): Promise<{
  appFrameAddress: (path: string) => string | null;
  carriedPath: (path: string) => string | null;
}> {
  const g = globalThis as unknown as Record<string, unknown>;
  g.LOOM_ACCOUNT_ORIGIN = "https://account.test";
  g.LOOM_CAPS_ACCOUNT = false;
  g.LOOM_CAPS_DEVICES = false;
  g.LOOM_CAPS_PAIRING = false;
  // THE TWO THE ADDRESS IS BUILT FROM: the mount this page is at (`/s/<session>`, `machinePath`), and the
  // device the lease named (`deviceHeld`, `sessionStorage`). Both are stubbed rather than emulated: what is
  // under test is the ADDRESS, not a browser's storage.
  Object.defineProperty(globalThis, "location", {
    value: { pathname: "/s/" + SESSION, origin: "https://relay.test", host: "relay.test" },
    configurable: true,
  });
  Object.defineProperty(globalThis, "sessionStorage", {
    value: {
      getItem: (key: string) => key === "loom.client.device" ? DEVICE : null,
      setItem: () => {},
      removeItem: () => {},
    },
    configurable: true,
  });
  return await import("../client/platform.relay.js") as unknown as {
    appFrameAddress: (path: string) => string | null;
    carriedPath: (path: string) => string | null;
  };
}

Deno.test("an app page's address carries the device, and the machine's own path after it", async () => {
  const { appFrameAddress } = await platform();
  // THE PAGE'S MOUNT SPELLING, which is what `conversation.js` `appUrl` gives (`/s/<session>/app/<name>/`),
  // and the version query it appends. Both must come out as an address this edge ROUTES: `/d/<id>` is the only
  // shape `routeOf` reads.
  assertEquals(
    appFrameAddress("/s/" + SESSION + "/app/board/"),
    "/d/" + DEVICE + "/a/" + SESSION + "/app/board/",
  );
  assertEquals(
    appFrameAddress("/s/" + SESSION + "/app/board/?v=3"),
    "/d/" + DEVICE + "/a/" + SESSION + "/app/board/?v=3",
  );
  // AND NOTHING ELSE IS ADDRESSED THIS WAY. An upload and a picture are not documents: they keep the blob
  // path (`assetUrl`'s), because an `<img>` has no base URL to get wrong and no socket to derive.
  assertEquals(appFrameAddress("/s/" + SESSION + "/upload/8e4ab7a9.png"), null);
  assertEquals(appFrameAddress("/s/" + SESSION + "/shown/abc"), null);
  assertEquals(appFrameAddress("/a/" + SESSION + "/apps"), null);
});

Deno.test("the worker's regex gives the page exactly the path the page will carry", async () => {
  const { appFrameAddress, carriedPath } = await platform();
  const address = appFrameAddress("/s/" + SESSION + "/app/board/");
  assert(address !== null);
  // THE ADDRESS THE FRAME IS ACTUALLY GIVEN, through the worker's own pattern: what comes out is the machine's
  // spelling, which is what the tunnel answers (`loomd/routes.ts` `^/a/([^/]+)/app/([^/]+)(?:/(.*))?$`).
  const found = CARRIED_FRAME.exec(new URL("https://relay.test" + address).pathname);
  assert(found !== null, "the worker did not recognise the address the page builds");
  assertEquals(found[1], "/a/" + SESSION + "/app/board/");
  assertEquals(carriedPath(found[1]), "/a/" + SESSION + "/app/board/");
  // AND A SUBRESOURCE IS THE SAME SHAPE, one segment further, with a query: `app.js` is the file whose absence
  // was half the measured fault.
  const script = CARRIED_FRAME.exec("/d/" + DEVICE + "/a/" + SESSION + "/app/board/app.js?v=3");
  assert(script !== null);
  assertEquals(script[1], "/a/" + SESSION + "/app/board/app.js?v=3");
  assertEquals(carriedPath(script[1]), "/a/" + SESSION + "/app/board/app.js?v=3");
});

Deno.test("everything the frame asks for that is NOT an app path is left to the network", async () => {
  const { carriedPath } = await platform();
  // THE ROOT-ABSOLUTE SHEET IS THE ONE THAT MATTERS AND IT IS DELIBERATELY NOT CARRIED: the edge's own build
  // writes `assets/theme.css` from `loom/shared/theme.ts` (`apps/loom-relay/build.ts`), so `/theme.css` on this
  // origin is answered by the asset layer - no credential, no tunnel, and no chance of a worker answering it
  // with something the machine never said.
  for (
    const outside of [
      "/theme.css",
      "/client/",
      "/client/ws",
      "/s/" + SESSION,
      "/settings",
      "/d/" + DEVICE + "/device",
      "/a/" + SESSION + "/apps",
    ]
  ) {
    assertEquals(carriedPath(outside), null, outside + " was claimed by the page");
    assertEquals(CARRIED_FRAME.test(outside), false, outside + " was claimed by the worker");
  }
});

Deno.test("the app's OWN SOCKET is not the worker's business, and cannot be: no fetch handler sees one", () => {
  // SAID OUT LOUD BECAUSE THE PATTERN DOES MATCH IT. `CARRIED_FRAME` is a path prefix over
  // `/a/<s>/app/<n>/...`, so `/d/<device>/a/<s>/app/board/ws` matches it - and that costs nothing, because
  // an engine never hands a WebSocket handshake to a `fetch` handler. What the socket needs is the other two
  // ends: the EDGE admits it as the class's fourth member and forwards it to the device (`relay_worker_test.ts`
  // arm four), and the MACHINE admits it by the page token in the page's own bytes (`loomd/routes.ts`
  // `registered.verdict("page", ...)`). A worker that tried to answer it would be answering a handshake it
  // cannot build.
  assertEquals(
    CARRIED_FRAME.exec("/d/" + DEVICE + "/a/" + SESSION + "/app/board/ws")?.[1],
    "/a/" + SESSION + "/app/board/ws",
  );
});

Deno.test("the worker is served at the origin root, so its scope covers what a frame asks for", () => {
  // THE SCOPE IS THE WHOLE MECHANISM: a worker at `/client/sw.js` controls `/client/` and would never see
  // `/d/<device>/a/...`, which is the address the frame loads from. `apps/loom-relay/build.ts` writes this
  // path into `assets/`, and the asset layer serves it at the root.
  assertEquals(SERVICE_WORKER_PATH, "/sw.js");
  assert(
    PATIENCE_MS >= 1000,
    "a worker that gives up in under a second cannot carry a cold tunnel",
  );
});
