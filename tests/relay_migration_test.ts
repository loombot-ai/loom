/**
 * WHAT THE RELAY'S CLIENT CHANNEL IS, AS TESTS RATHER THAN A PARAGRAPH (Phase 5, 2026-10-17).
 *
 * THE OLD PATH IS GONE. It was: the edge rendering the artifact's three documents at `/`, `/a/<id>` and
 * `/settings`, their hashed files under `/__loom/`, the service worker served at `/__loom/sw.js`, and the
 * remote client's own half (`client/remote.js`) that held the tunnel and registered that worker. Every one of
 * those had exactly one consumer -- the page this edge served -- and the page and the worker were ONE
 * retirement, because the page refuses to start without the registration. So they went together, with the
 * artifact (`relay/worker/remote_assets.json`), the file map that read it and the remote build pass behind
 * them. What that leaves is in the three tests below, and the SURVIVORS are named where they are asserted.
 *
 * THE NEW PATH IS ONE DOCUMENT AND ONE SOCKET. `relay/worker/assets/client/index.html` is built by
 * `relay/peer/build.ts` from `relay/peer/client_page.ts`, carrying its own markup, its own style and its own
 * bundle INLINE - so it fetches NOTHING, names no `/__loom/` file and registers no service worker. It dials
 * ONE socket at `CLIENT_SOCKET_PATH`, same-origin with itself. Its rig is `tests/relay_client_page_test.ts`
 * (the built bytes, a fake DOM and a REAL `deviceSessions()` far end) and, for a real browser against a real
 * relay, a real account and a real loomd, `relay/worker/new_page_check.ts`.
 *
 * WHAT THIS FILE IS FOR NOW: a retirement that is not asserted is a tree that reads as finished while half of
 * it is still there. Every test below is a fact about the tree today, so the day somebody puts one of these
 * things back, this file says WHICH.
 */
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { CLIENT_PAGE_ASSET, CLIENT_PAGE_PATH } from "../relay/worker/remote.ts";
import worker from "../relay/worker/index.ts";
import type { RelayEnv } from "../relay/worker/workerd.ts";
import { CLIENT_SOCKET_PATH, isClientPath, PANEL_PATH } from "../relay/worker/routing.ts";
import { CLIENT_PAGE_OUT } from "../relay/peer/build.ts";

const ID = "0123456789abcdef0123456789abcdef";

/**
 * THE EDGE'S OWN WORKER, DRIVEN WITH A FAKE ASSET LAYER THAT ANSWERS ONE FILE: the client's own document.
 * Every other path is the Worker's answer and not a file's, which is what makes the four 404s below a fact
 * about this relay rather than about a directory. The object answers 500 loudly: a path that woke a device is
 * a path that fell through the two rules that should have caught it.
 */
function edge(): Promise<{ asked: string[]; answer: (path: string) => Promise<Response> }> {
  return (async () => {
    const asked: string[] = [];
    const bytes = await Deno.readFile(CLIENT_PAGE_OUT);
    const env = {
      RELAY_DEVICE: {
        idFromName: (name: string) => name,
        get: () => ({
          fetch: () => Promise.resolve(new Response("the request woke a device", { status: 500 })),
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
    return {
      asked,
      answer: (path: string) => worker.fetch(new Request("https://relay.loombot.ai" + path), env),
    };
  })();
}

Deno.test("migration: the relay serves NO old page, and the four addresses it served are its own 404", async () => {
  const { asked, answer } = await edge();
  // THE OLD PATH'S OWN ADDRESSES, and each was a 200 before the retirement: the artifact's three documents
  // out of `remote_assets.json`, and the service worker out of the asset file `SW_ASSET` named. What answers
  // now is the relay's URL rule -- this relay routes by device id, and none of these names one -- so the
  // answer is the SAME 404 a made-up path gets, and it is not a document.
  for (const path of ["/a/" + ID, "/settings", "/__loom/sw.js", "/__loom/home.abc.js"]) {
    const response = await answer(path);
    assertEquals(response.status, 404, path + " is answered again");
    assertStringIncludes(await response.text(), "this relay routes by device id", path);
  }
  // AND THE ONE ADDRESS THE ACCOUNT HANDS OUT IS THE WAY IN RATHER THAN A 404: `apps/loom-account/src/
  // clients.ts` `phoneLink` is `RELAY_ORIGIN + "/?ticket=" + ticket`, so a person's one link lands on this
  // host's ROOT. It is a redirect to the document's own address with the query string kept - the ticket is
  // the page's business (`relay/peer/client_page.ts` `boot`) and never the relay's to read - and it costs no
  // asset read, which is why it works in an environment whose binding holds one file.
  const wayIn = await answer("/?ticket=one");
  assertEquals(
    wayIn.status,
    307,
    "the account's own link is not the way in: " + await wayIn.text(),
  );
  assertEquals(wayIn.headers.get("location"), "https://relay.loombot.ai/client/?ticket=one");
  assertEquals(asked, [], "the way in read a file: " + asked.join(", "));
  // AND NOTHING WOKE A DEVICE, which is what a request for a page must cost: the four refusals above are one
  // hash and a 404, and the only file this edge reads is the one its own route names.
  assertEquals(asked, [], "a request for the old page read an asset: " + asked.join(", "));
  // AND THE FILE MAP IS NOT A ROUTE FOR A FILE THAT DOES NOT EXIST: `/__loom/` names nothing at all now,
  // where it used to answer a 404 for an unknown name and 200 for a known one.
  assert(CLIENT_PAGE_PATH.startsWith("/client/"), CLIENT_PAGE_PATH);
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
  const { asked, answer } = await edge();
  const response = await answer(CLIENT_PAGE_PATH);
  assertEquals(asked, [CLIENT_PAGE_ASSET], "the route did not read the document the build writes");
  assertEquals(
    response.status,
    200,
    "the client's own document is not served at " + CLIENT_PAGE_PATH,
  );
  assertEquals(await response.text(), page, "what came back is not the bytes the build wrote");
  assertEquals(response.headers.get("content-type"), "text/html; charset=utf-8");
  // A DOCUMENT IS NEVER IMMUTABLE: this one inlines the current build's bundle, so a browser must
  // revalidate it rather than keep yesterday's page.
  assertEquals(response.headers.get("cache-control"), "no-cache");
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
});

Deno.test("migration: what the old path was is GONE from the tree, and the survivors are named", async () => {
  // THE FOUR FILES BEHIND THE FOUR 404s ABOVE, and non-existence is asserted rather than assumed: a file that
  // comes back is a route that comes back with it, and this is the assertion that fails first.
  const gone: readonly (readonly [string, string])[] = [
    ["relay/worker/remote_assets.json", "the artifact the edge rendered the three documents from"],
    [
      "relay/peer/sw.ts",
      "the service worker's source, whose only registrars were that page and a shell",
    ],
    ["relay/worker/assets/d/sw.js", "the served worker script (`SW_ASSET` named it)"],
    [
      "client/remote.js",
      "the remote client's half: the tunnel it held and the worker it registered",
    ],
  ];
  for (const [path, why] of gone) {
    let there: Deno.FileInfo | null = null;
    try {
      there = await Deno.stat(new URL("../" + path, import.meta.url));
    } catch (err) {
      assert(err instanceof Deno.errors.NotFound, path + ": " + String(err));
    }
    assertEquals(there, null, path + " is back: " + why);
  }
  // AND THE SURVIVOR: the seam MOVED and did not go away (`client/remote.local.js` was deleted 2026-10-17).
  //
  // What used to be a substitution between two FILES (`remote.js` for `remote.local.js`, chosen by
  // `tools/page_build.ts`) is now a substitution between two PLATFORMS, and the choice belongs to the build
  // (`tools/client_build.ts` for the edge, the default for loomd). `panel.js` names ONE file and the build
  // decides what it means: `docs/client-split.md` §14, one source and two builds.
  //
  // SO THIS GUARD NAMES THE NEW SEAM, and it asserts the property the old one asserted: the page imports the
  // platform by a NAME the build can substitute, and BOTH implementations really have the names the page
  // calls. A half that quietly stopped exporting one of them is the failure this catches.
  const panel = await Deno.readTextFile(new URL("../client/panel.js", import.meta.url));
  assertStringIncludes(
    panel,
    'from "./platform.js"',
    "panel.js imports a platform that is not there",
  );
  const local = await Deno.readTextFile(new URL("../client/platform.js", import.meta.url));
  const edge = await Deno.readTextFile(new URL("../client/platform.tunnel.js", import.meta.url));
  for (const name of ["startRemote", "whenCarried", "send", "renew", "doorUrl", "capabilities"]) {
    assertStringIncludes(local, name, "the local platform lost " + name + ", which panel.js calls");
    assertStringIncludes(edge, name, "the edge platform lost " + name + ", which panel.js calls");
  }
  // AND THE CONSTRAINT, as bytes rather than as a promise: the file that reaches the relay is NOT reachable
  // from the local platform. Measured 2026-10-14: with the branch merely defined away, `@noble` and the
  // transport still came to 62,297 bytes in the local artifact (81,503 -> 143,800 on the session page).
  assert(
    !/from "\.\.\/relay\//.test(local),
    "client/platform.js imports the relay: a define cannot cut an import, and the local build carries it",
  );
});

Deno.test("migration: the lease's class has THREE members, and two of them outlive their dialer", () => {
  // THE OWNER'S NARROWED CLASS (`routing.ts` `isClientPath`), written here WITH ITS CONSUMERS. Two of the
  // three named the OLD page, which is gone; the class itself is NOT narrowed here, and that is a decision
  // rather than an omission: it is an entitlement boundary (what a client LEASE buys at this edge), and
  // narrowing it is its own change with its own measurement, not a side effect of deleting a page. What this
  // test does is say which member has no dialer left, so the change that narrows it knows what it is doing.
  const members: readonly (readonly [string, string])[] = [
    [
      PANEL_PATH,
      "the tunnel the OLD page dialled (`client/remote.js` `tunnelUrl`) - NO DIALER LEFT, and its 403 is" +
      " still refused in the same bytes as the survivor's",
    ],
    [
      // THE SHAPE IS A REGEX IN `routing.ts` (`SESSION_SOCKET`, `/^\/a\/[^/]+\/ws$/`) rather than a constant,
      // so the literal here is the shape itself and not a second spelling of it.
      "/a/" + ID + "/ws",
      "one session's own socket, opened by `client/conversation.js` - which is loomd's own page's code and" +
      " SURVIVES, but only ever dials it at loomd's door, where no lease is asked for",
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
