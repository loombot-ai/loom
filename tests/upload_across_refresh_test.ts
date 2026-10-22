// THE DECISION BEHIND THE IMAGE THAT 404'd AFTER A REFRESH (card t20261022-030939-c6a3).
//
// Measured in a real browser through the real relay (rig run 2026-10-21): a pasted image's chip draws its
// picture again after a REFRESH, and the fetch it makes is refused - because `startRemote` assigns `client`
// before the handshake makes it usable, so the request goes out in the gap. `assetUrl` then fell back to the
// MACHINE's path (/a/<session>/upload/<id>), which on this home is an address the edge answers 404 for, in the
// relay's own words: "this relay routes by device id and this URL names none". The machine, asked the same
// path with its own cookie at the same moment, answered 200 with the PNG - so the bytes were never missing.
//
// WHAT IS WORTH A TEST HERE IS THE DECISION, not the page: `client/platform.relay.js` is only ever run by a
// browser, and the two functions below were extracted for exactly this (the same move `renewalGuard` made).
// The module is imported DYNAMICALLY, after the names a build replaces are on `globalThis`: a static import is
// hoisted above them, and an evaluation that threw is cached for the life of the process.
import { assert, assertEquals, assertMatch } from "@std/assert";

/** The page's own module, loaded the way a build delivers it: the defines are properties, then import. */
async function platform(): Promise<{
  tunnelUp: (held: unknown) => boolean;
  assetSrc: (came: string | null) => string;
  MISSING_ASSET: string;
}> {
  const g = globalThis as unknown as Record<string, unknown>;
  g.LOOM_ACCOUNT_ORIGIN = "https://account.test";
  g.LOOM_CAPS_ACCOUNT = false;
  g.LOOM_CAPS_DEVICES = false;
  g.LOOM_CAPS_PAIRING = false;
  return await import("../client/platform.relay.js") as unknown as {
    tunnelUp: (held: unknown) => boolean;
    assetSrc: (came: string | null) => string;
    MISSING_ASSET: string;
  };
}

Deno.test("a client object with no link yet is NOT a tunnel: the request must queue", async () => {
  const { tunnelUp } = await platform();
  // THE RED CASE OF CARD t20261022-030939-c6a3. `startRemote` assigns `client` and only then dials, so this
  // is the state the page is in for the first second of every load. Read as "there is a client, send it" it
  // puts the request on a link that does not exist, `PeerHttp.request` throws `linkGone`, and the caller sees
  // a failure where the truth was "not yet".
  assertEquals(tunnelUp({ ready: false }), false);
  // The states on either side of it, so the fix cannot be satisfied by answering false to everything.
  assertEquals(tunnelUp(null), false);
  assertEquals(tunnelUp(undefined), false);
  assertEquals(tunnelUp({ ready: true }), true);
});

Deno.test("a picture whose bytes did not come down the tunnel is NEVER named on this edge", async () => {
  const { assetSrc, MISSING_ASSET } = await platform();
  const machinePath = "/a/20261002T033536/upload/8e4ab7a9-60ef-4c4d-83e2-0882055e520c.png";
  const mounted = "/s/20261002T033536/upload/8e4ab7a9-60ef-4c4d-83e2-0882055e520c.png";

  const came = assetSrc(null);
  // THE INVARIANT, and the one the old fallback broke: whatever an <img> is handed must not be a path this
  // host has to answer, because `<img src>` carries no credential and the relay's router refuses every path
  // that is not the document or a socket. (Measured: the edge answered 404 in its own words, 67 bytes.)
  assertEquals(came, MISSING_ASSET);
  assert(came !== machinePath, "the machine's own path was handed to the element");
  assert(came !== mounted, "the page's mount spelling was handed to the element");
  assert(
    !came.startsWith("/"),
    "the fallback is a root-relative path, i.e. a request to this edge",
  );
  assert(!came.startsWith("blob:"), "a failure is not dressed as a blob URL");
  // AND IT IS BYTES THAT ARE NOT AN IMAGE, which is what makes the element's own `error` handler run and the
  // chip say "gone" (`.chip.gone img { display:none }`) instead of drawing an empty square. Measured in Chrome
  // 155: an <img> given this value fires `error` and never `load`.
  assertMatch(came, /^data:/);

  // And the successful side is passed through untouched: this function decides a failure, not a success.
  const blob = "blob:https://relay.loom.bot/da6f920f-7a81-4992-b846-b0431b7f25b1";
  assertEquals(assetSrc(blob), blob);
});
