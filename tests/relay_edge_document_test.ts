/**
 * WHICH DOCUMENT THE EDGE SENDS FOR A CLIENT PATH, AND WHY THE READER'S KIND DECIDES IT.
 *
 * THE DEFECT THIS PINS (measured on the live Worker 2026-10-16, and it is the whole of the owner's phone
 * saying `connecting…` forever): `https://relay.loombot.ai/` answered LOOMD's page sketch -- 3267 bytes, ids
 * `wsbody wslist account provhint`, script `/__loom/home.435a897cd0bb8051.js` -- and that script opens a
 * WebSocket to LOOMD's own `/ws`. The relay's OWN shell (`relay/peer_page.ts` `phonePage`, 149628 bytes, one
 * inline module built from `relay/peer/main.ts`) is the thing that registers the service worker, keeps the
 * page in `#loom-frame` and lets `/__loom/frame.js` replace that socket with one that goes down the tunnel.
 * Nothing served it, so nothing replaced the socket, so it was dialled straight at the edge -- and a
 * WebSocket upgrade cannot reach a Worker.
 *
 * THE SPLIT IS THE BROWSER'S TO MAKE: a top-level document navigation carries `Sec-Fetch-Dest: document`,
 * and the shell's own frame asking for the SAME URL carries `iframe`. Measured against a local
 * `wrangler dev` after the change: `document` -> 149628 bytes with `loom-frame` three times; `iframe` ->
 * 3267 bytes with `wslist` and `wsbody`; no header at all -> the sketch, which is what an unknown caller
 * has always been given.
 *
 * THE UNIT HALF below pins the two facts this rests on; the end-to-end half is the measured run above,
 * reproducible with `wrangler dev` and two curls.
 */
import { assert } from "@std/assert";
import { isTopLevelDocument } from "../relay/worker/index.ts";

const req = (headers: Record<string, string>) => new Request("https://relay.test/", { headers });

Deno.test("only a WINDOW is top-level: a frame, a fetch and an old client are not", () => {
  assert(
    isTopLevelDocument(req({ "sec-fetch-dest": "document", "sec-fetch-mode": "navigate" })),
    "a top-level navigation is the shell's reader",
  );
  assert(
    isTopLevelDocument(req({ "sec-fetch-dest": "document" })),
    "dest alone is enough: some clients omit mode",
  );
  // THE WHOLE POINT OF THE SPLIT: the shell's own frame asks for `/` too, and must NOT be given the shell
  // (that would be a shell inside a shell, and loomd's page would never be reached).
  assert(!isTopLevelDocument(req({ "sec-fetch-dest": "iframe", "sec-fetch-mode": "navigate" })));
  assert(!isTopLevelDocument(req({ "sec-fetch-dest": "empty", "sec-fetch-mode": "cors" })));
  assert(!isTopLevelDocument(req({})), "an unknown caller keeps getting the answer it always got");
});

Deno.test("the shell asset is the one that knows about frames and the unpaired state", async () => {
  const html = await Deno.readTextFile("relay/worker/assets/index.html");
  assert(html.includes('id="loom-frame"') || html.includes("loom-frame"), "the shell has no frame");
  assert(html.includes("loom-unpaired"), "the shell has no unpaired notice");
  assert(html.includes("loom-status"), "the shell has no status line");
});
