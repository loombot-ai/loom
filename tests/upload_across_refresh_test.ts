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
//
// **THE SECOND HALF OF THE CARD IS IN THE SECOND HALF OF THIS FILE** (2026-10-22): the draft holds the BYTES
// of a pasted picture, and `client/draft.js` is what the page and this file agree about. That module needs no
// build defines and touches no DOM at load, so it is imported STATICALLY, at the top, like any other.
import { assert, assertEquals, assertMatch } from "@std/assert";
import { chipRecord, loadable, looksOf, takenChips } from "../client/draft.js";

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

// ── THE SECOND HALF: THE DRAFT HOLDS THE BYTES, AND THE MACHINE IS TOLD AT THE SEND ─────────────────────────
//
// A pasted image used to be a POST at the moment of the paste, with the draft keeping {id, kind, name} — a
// POINTER to a file on the machine. Xiaohu pasted one, sent nothing, pressed refresh, and got his words back
// without the picture: a restored pointer can only re-GET a path, and the file it named was on the machine
// belonging to no message at all. The browser measurement of the fix is the rig
// (`test/browser-test/upload_local.ts`: no request at the paste, an 8121-byte blob in IndexedDB, a refresh
// drawn from a `blob:` with zero requests, one POST at the send, no bytes after `sent`). What a test in here
// can hold is the DECISION, which is `client/draft.js`.

Deno.test("the draft keeps a KEY and two words for a picture, and never a pointer to the machine", () => {
  const chip = {
    key: "k-1",
    id: "8e4ab7a9-0000-4000-8000-000000000000.png",
    kind: "image",
    name: "shot.png",
    blob: {},
  };
  // (The module is plain browser JavaScript, so its exports are `any` here: the SHAPE is what is asserted.)
  const kept = chipRecord(chip) as Record<string, unknown>;
  // THE POINTER IS THE BUG: an id names a file the machine holds, and a draft that keeps one is a draft whose
  // picture dies with the run it was pasted into.
  assertEquals(
    "id" in kept,
    false,
    "an id in the draft is a pointer, and a pointer is what this removes",
  );
  assertEquals(kept, { kind: "image", name: "shot.png", key: "k-1" });
  // AND NOT THE BYTES EITHER: localStorage is where the draft lives, and a couple of megabytes of base64 is
  // over the quota of the whole origin. The key is what finds the blob in IndexedDB.
  assert(!("blob" in kept), "the bytes are IndexedDB's, not the draft's own record");
  // A CHIP PASTED BEFORE THIS CHANGE HAS NO KEY AND IS STILL A POINTER. A page left open across the deploy must
  // not lose somebody's in-flight paste, so it is written back as what it is.
  assertEquals(
    chipRecord({ id: "old.png", kind: "image", name: "old.png" }) as Record<string, unknown>,
    {
      kind: "image",
      name: "old.png",
      id: "old.png",
    },
  );
});

Deno.test("a stored chip is loadable only when something can be drawn and sent", () => {
  assert(loadable({ key: "k-1", kind: "image", name: "a.png" }), "bytes under a key");
  assert(
    loadable({ id: "up.png", kind: "image", name: "a.png" }),
    "a pointer from before the change",
  );
  // A RECORD WITH NOTHING TO LOAD IS DROPPED rather than drawn: a chip that could only fail is worse than no
  // chip — there would be nothing to show and nothing to put in a message.
  assertEquals(loadable({ kind: "image", name: "a.png" }), false, "no key and no id");
  assertEquals(loadable({ key: "k-1", kind: "image" }), false, "no name to show");
  assertEquals(loadable(null), false);
  assertEquals(loadable("[]"), false);
});

Deno.test("a picture's bytes go when the machine TAKES the message, and stay when it refuses it", () => {
  const chips = [
    { key: "k-1", id: "a.png", kind: "image", name: "a.png" },
    { key: "k-2", id: "b.png", kind: "image", name: "b.png" },
    { key: "k-3", kind: "image", name: "pasted-in-flight.png" },
  ];
  const keys = (list: unknown[]) => (list as { key: string }[]).map((c) => c.key);
  assertEquals(keys(takenChips(chips, ["a.png", "b.png"])), ["k-1", "k-2"]);
  // A PICTURE STILL GOING UP IS NOT TAKEN BY A MESSAGE IT WAS NOT PART OF.
  assertEquals(keys(takenChips(chips, ["a.png"])), ["k-1"]);
  // AND AN ID NOTHING IN THE COMPOSER HOLDS TAKES NOTHING: a refusal carries the ids it was given, and a
  // refusal is not a `sent` — nothing here may delete a picture the machine never accepted, because a refusal
  // means the person may press send again.
  assertEquals(takenChips(chips, ["nowhere.png"]), []);
  assertEquals(takenChips(chips, []), []);
});

Deno.test("what a pasted file looks like is read from its first bytes, for the chip's own drawing", () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0]);
  const gif = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]);
  const webp = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]);
  const pdf = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31]);
  const text = new TextEncoder().encode("this is not an attachment");
  assertEquals([png, jpeg, gif, webp].map((b) => looksOf(b)), ["image", "image", "image", "image"]);
  assertEquals(looksOf(pdf), "pdf");
  // THE BROWSER HAS NO SERVER TO ASK, so anything it cannot NAME is still a chip — drawn without a picture and
  // refused, in the machine's own words, when the message goes.
  assertEquals(looksOf(text), "");
  assertEquals(looksOf(new Uint8Array(0)), "");
  // A RIFF THAT IS NOT WEBP IS NOT AN IMAGE (a .wav is RIFF too, and the bytes at 8 are what say which).
  assertEquals(
    looksOf(new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x41, 0x56, 0x45])),
    "",
  );
});
