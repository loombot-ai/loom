/**
 * THE MIGRATION'S OWN STATE, AS TESTS RATHER THAN A PARAGRAPH (Phase 5, 2026-10-17).
 *
 * THE PHASE IS 'MIGRATE WITH BOTH PATHS ALIVE', so what this file pins is what BOTH OF THEM ARE, and the
 * last test pins what would have to be true for the OLD one to go. That is the whole reason it exists: a
 * migration whose state lives only in prose is the kind that never ends, and a tree that has quietly retired
 * half of one is a tree that reads as finished. Every assertion below is a fact about the tree today, so the
 * day somebody deletes one half, this file says WHICH half.
 *
 * THE OLD PATH is loomd's own page, served by the edge through the tunnel, with a service worker carrying
 * its data calls: the artifact's three documents at `/`, `/a/<id>` and `/settings`, their files under
 * `/__loom/`, the worker served at `SW_PATH`, and a window that holds the tunnel and dials `/d/<id>/panel`.
 * It is what a person uses TODAY, and its rigs are `relay/worker/edge_check.ts` and
 * `relay/worker/phone_check.ts` (both still run against it, on purpose: retire them first and the only
 * evidence that the old path works disappears before the new one is trusted).
 *
 * THE NEW PATH is a page loombot serves (§1.6): `relay/worker/assets/client/index.html`, built by
 * `relay/peer/build.ts` from `relay/peer/client_page.ts`, carrying its own markup, its own style and its own
 * bundle INLINE - so it fetches NOTHING, names no `/__loom/` file and registers no service worker. It dials
 * ONE socket at `CLIENT_SOCKET_PATH`, same-origin with itself. Its rig is `tests/relay_client_page_test.ts`:
 * the built bytes, a fake DOM and a REAL `deviceSessions()` far end.
 */
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import {
  CLIENT_PAGE_ASSET,
  CLIENT_PAGE_PATH,
  clientAnswer,
  FILE_PREFIX,
  SW_PATH,
} from "../relay/worker/remote.ts";
import worker from "../relay/worker/index.ts";
import type { RelayEnv } from "../relay/worker/workerd.ts";
import { CLIENT_SOCKET_PATH, isClientPath, PANEL_PATH } from "../relay/worker/routing.ts";
import { CLIENT_PAGE_OUT } from "../relay/peer/build.ts";

const ID = "0123456789abcdef0123456789abcdef";

Deno.test("migration: the OLD path is loomd's page served by the edge, and it is still alive", async () => {
  for (const path of ["/", "/a/" + ID, "/settings"]) {
    const answer = clientAnswer(path);
    assert(answer !== null, "the old path's document at " + path + " is not served any more");
    // A DOCUMENT IS NEVER IMMUTABLE: it names the CURRENT build's hashes (`remote.ts`), which is one of the
    // two things that make it a document rather than a file.
    assertEquals(answer.headers.get("cache-control"), "no-cache");
    const html = await answer.text();
    // THE PAGE'S OWN SCRIPT, not the first `src=` in the document: a session's document names KaTeX ahead of
    // it (`remote.ts` `BEFORE`), so the entry point is the element that carries the failure handler - the same
    // shape `tests/remote_client_test.ts` parses.
    const src = /<script[^>]* src="([^"]+)" onerror="loomScriptFailed[(]this[)]"/.exec(html)?.[1] ??
      "";
    assert(src.startsWith(FILE_PREFIX), path + " names no file of the client's own: " + src);
    const script = clientAnswer(src);
    assert(script !== null, "the document's own script is not a file the edge has: " + src);
    // **AND THE SCRIPT CANNOT HOLD WITHOUT THE WORKER.** This is the fact that makes the old path and the
    // worker ONE retirement rather than two (Phase 4's measurement, and why the worker is still served): the
    // page registers `SW_PATH` at scope `/` and refuses to start when it cannot - so the answer it gives a
    // browser with no worker is a SENTENCE, not a broken page.
    const text = await script.text();
    assertStringIncludes(
      text,
      "no-worker",
      path + " no longer refuses to start without its worker",
    );
    assertStringIncludes(text, SW_PATH, path + " no longer registers the worker it needs");
  }
});

Deno.test("migration: the NEW path is ONE built document with one socket, and it fetches nothing", async () => {
  const page = await Deno.readTextFile(CLIENT_PAGE_OUT);
  // WHERE IT IS SERVED FROM IS A ROUTE, AND NOT THE FILE'S OWN PATH. The worker's asset directory IS the
  // origin (`wrangler.toml`: `[assets] directory = "./assets"`, `binding = "ASSETS"`), so the built file
  // has an address on paper -- but `run_worker_first = true` sends EVERY path to the Worker and the asset
  // layer is reached only through `env.ASSETS`, so a file's path is a URL only when a route hands it out.
  // For this one the route is the DIRECTORY, `/client/`: an asset layer canonicalises a directory's index
  // file to that directory, so `/client/index.html` is a 307 to `/client/` where the asset layer answers at
  // all, and no route here. MEASURED before the route existed, in a real browser against the committed
  // artifact: the built document was the Worker's own 404 at every address
  // (`relay/worker/new_page_check.ts`). The sentence this replaced -- 'no route has to be added for it' --
  // asserted a convenience nobody had measured, which is why nobody looked.
  assert(
    CLIENT_PAGE_OUT.endsWith("relay/worker/assets/client/index.html"),
    "the new page moved out of the asset directory: " + CLIENT_PAGE_OUT,
  );
  // THE ROUTE, ASKED OF THE WORKER ITSELF AND WITH NOTHING OFFERED: no lease, no cookie, no header that
  // could be a credential. That is the request a browser makes before it holds anything, and the document
  // it gets is the same bytes for every visitor. The binding below is a fake that answers ONE file - the
  // one the route is supposed to read - so the indirection is pinned as well as the answer, and the object
  // it would wake answers 500 loudly if the route ever fell through to it.
  const asked: string[] = [];
  const bytes = await Deno.readFile(CLIENT_PAGE_OUT);
  const env = {
    RELAY_DEVICE: {
      idFromName: (name: string) => name,
      get: () => ({
        fetch: () => Promise.resolve(new Response("the document woke an object", { status: 500 })),
      }),
    },
    ASSETS: {
      fetch(request: Request): Promise<Response> {
        const path = new URL(request.url).pathname;
        asked.push(path);
        return Promise.resolve(
          path === CLIENT_PAGE_ASSET
            ? new Response(bytes, { headers: { "content-type": "text/html; charset=utf-8" } })
            : new Response("no such file here", { status: 404 }),
        );
      },
    },
  } satisfies RelayEnv;
  const answer = await worker.fetch(
    new Request("https://relay.loombot.ai" + CLIENT_PAGE_PATH),
    env,
  );
  assertEquals(asked, [CLIENT_PAGE_ASSET], "the route did not read the document the build writes");
  assertEquals(
    answer.status,
    200,
    "the client's own document is not served at " + CLIENT_PAGE_PATH,
  );
  assertEquals(await answer.text(), page, "what came back is not the bytes the build wrote");
  assertEquals(answer.headers.get("content-type"), "text/html; charset=utf-8");
  // A DOCUMENT IS NEVER IMMUTABLE: this one inlines the current build's bundle, so a browser must
  // revalidate it rather than keep yesterday's page - the same rule the edge's other documents carry.
  assertEquals(answer.headers.get("cache-control"), "no-cache");
  // AND IT IS OUTSIDE THE LEASE'S CLASS, which is the other half of 'public': `isClientPath` is what a
  // client LEASE buys (`relay/worker/routing.ts`), and a document bought by nobody is not a member of it.
  assertEquals(
    isClientPath(CLIENT_PAGE_PATH),
    false,
    "the client's document joined the lease's class: a browser that holds nothing is its caller",
  );
  // NOTHING TO FETCH, which is the page's design and not a size claim: no `/__loom/` file (so nothing for a
  // worker to intercept) and no worker registration at all.
  assertEquals(page.includes("__loom"), false, "the new page names a file under /__loom/");
  assertEquals(page.includes("serviceWorker"), false, "the new page registers a service worker");
  assertStringIncludes(page, CLIENT_SOCKET_PATH, "the page does not dial its one socket");
  // AND THE SOCKET IS NOT THE EDGE'S ANSWER: `index.ts` branches on this path BEFORE `clientAnswer`, so a
  // null here is the split working rather than a gap.
  assertEquals(
    clientAnswer(CLIENT_SOCKET_PATH),
    null,
    "the edge renders a Response for the client's socket",
  );
});

Deno.test("migration: the lease's class has THREE members, each with the consumer that dials it", () => {
  // THE OWNER'S NARROWED CLASS (`routing.ts` `isClientPath`), written here WITH ITS CONSUMERS, because the
  // design's sentence about it is about the FUTURE: 'the lease's path class then has ONE shape' once the old
  // page is retired. Until then the class has three members and two of them belong to that page.
  const members: readonly (readonly [string, string])[] = [
    [
      PANEL_PATH,
      "the tunnel the OLD page dials: `client/remote.js` `tunnelUrl` builds /d/<device>/panel - rides with" +
      " the page",
    ],
    [
      // THE SHAPE IS A REGEX IN `routing.ts` (`SESSION_SOCKET`, `/^\/a\/[^/]+\/ws$/`) rather than a constant,
      // so the literal here is the shape itself and not a second spelling of it.
      "/a/" + ID + "/ws",
      "one session's own socket, opened by the OLD page's panel (`client/conversation.js`) - rides with it",
    ],
    [CLIENT_SOCKET_PATH, "the NEW page's ONE socket (`relay/peer/client_page.ts`) - the survivor"],
  ];
  for (const [path, why] of members) assert(isClientPath(path), path + " left the class: " + why);
  // AND NOTHING ELSE IS IN IT, which is what makes the class an entitlement boundary rather than a second
  // router: the machine's own paths are refused on a lease whether or not the READER meant well - the
  // measurement that narrowed this class was `/stop` and `/v1/chat` on a live remote lease.
  for (const path of ["/stop", "/v1/chat", "/upload/x", "/a/" + ID + "/app/viewer/ws"]) {
    assertEquals(isClientPath(path), false, path + " is inside the lease's class");
  }
});

Deno.test("migration: the OLD path is NOT removable yet, and what would have to change is written here", async () => {
  // THE THREE THINGS, IN THE ORDER THEY DECIDE IT. Two are in this tree and the third is not, and it is the
  // third that Phase 5 is really about - so it is written here as a fact rather than left in a report.
  //
  // 1. A REAL PERSON'S SESSION THROUGH THE NEW PAGE. Not in the tree: `tests/relay_client_page_test.ts`
  //    drives the BUILT BYTES with a fake DOM and a real far end, and `relay/worker/phone_check.ts` drives
  //    the OLD page with a real browser and a real relay. What no rig does yet is a real browser, the real
  //    edge and a real lease on the new page - 'a fake DOM is not a person' - and until that exists the new
  //    path is proven to the level of its protocol, not to the level of its use.
  // 2. THE VOCABULARY. The new client's inventory is four paths and one socket; the page it replaces dials
  //    many more (REWRITE-PLAN.md carries the triage of the fourteen, and eight of them belong to loomd's
  //    OWN page, which no phase retires), so 'the old path can go' is also a
  //    statement about what the new page cannot do yet.
  // 3. NOTHING LEFT NAMING IT. `client/remote.js` registers SW_PATH and refuses without it (asserted above),
  //    so the page and the worker are ONE retirement - which is exactly the ruling Phase 4 reached.
  //
  // The tree CAN assert the two halves are still both standing, and that is what this does: red the day
  // somebody retires one of them silently, green for as long as the phase is honestly mid-way.
  assert(clientAnswer("/") !== null, "the old documents are gone while the new path is not proven");
  assert(isClientPath(CLIENT_SOCKET_PATH), "the new path's socket left the lease's class");
  const page = await Deno.stat(CLIENT_PAGE_OUT);
  assert(page.size > 1000, "the new page is no longer built: " + page.size + " bytes");
  assert(
    isClientPath(PANEL_PATH),
    "the old page's tunnel left the lease's class before the page did",
  );
});
