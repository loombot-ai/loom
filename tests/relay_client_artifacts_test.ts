/**
 * THE ARTIFACTS OF ONE BUILD, AND THE DOOR A REDIRECT COMES THROUGH.
 *
 * WHAT THIS FILE WAS. It was `relay_subresources_test.ts`, the no-browser half of the SERVICE WORKER design
 * (`docs/relay-subresources.md`): which requests the worker answered, what it spliced into a frame's
 * document, that the shipped worker, the phone's shell and the client's page were the bytes their sources
 * make and carried ONE build id. THE WORKER WENT WITH THE REMOTE CLIENT (2026-10-17, `relay_migration_test.ts`
 * is that retirement as assertions), and everything above about the worker's own behaviour went with it. TWO
 * TESTS ARE NOT ABOUT THE WORKER and stayed:
 *
 *   - THE FAMILY'S BYTES AND ID, which is what catches a source edited without a rebuild (the one failure a
 *     reader cannot see: the artifact on disk is the old program and every other test is green), and
 *   - THE DOOR'S REDIRECT, which is loomd's answer carried back verbatim and has nothing to do with a page.
 *
 * WHAT IT DOES NOT COVER, said rather than implied: that a browser really sends these requests the way this
 * design assumed is a measurement (`docs/relay-subresources.md`), and the worker that measurement was about
 * is gone.
 */
import { assertEquals, assertStringIncludes } from "@std/assert";
import { type Build, CLIENT_PAGE_OUT, renderBuild } from "../relay/peer/build.ts";
import { PAGE_BUNDLE, phonePage } from "../relay/peer_page.ts";
import { loopbackDoor } from "../relay/door.ts";

Deno.test("worker: the phone's page and the client's are the bytes their sources make, and carry ONE build id", async () => {
  // THE FAMILY IS TWO ARTIFACTS AND ONE ID, and it used to be three: the service worker was the second until
  // 2026-10-17. EVERY artifact is compared BYTE FOR BYTE, because a committed artifact can go stale and a
  // build id that moved in one place and not the others is the one failure a reader cannot see.
  const scratch = await Deno.makeTempDir({ prefix: "loom-build-family-" });
  let built: Build;
  try {
    built = await renderBuild(scratch);
  } finally {
    await Deno.remove(scratch, { recursive: true });
  }
  assertEquals(
    PAGE_BUNDLE,
    built.page,
    "relay/peer/page.js is stale: run deno run -A relay/peer/build.ts",
  );
  const client = await Deno.readTextFile(CLIENT_PAGE_OUT);
  assertEquals(
    client,
    built.client,
    "relay/worker/assets/client/index.html is stale: run deno run -A relay/peer/build.ts",
  );
  const shell = await Deno.readTextFile(
    new URL("../relay/worker/assets/index.html", import.meta.url),
  );
  assertEquals(
    shell,
    phonePage(),
    "relay/worker/assets/index.html is stale: run deno run -A relay/peer/shell.ts",
  );
  for (
    const [name, text] of [["page.js", PAGE_BUNDLE], ["the client's page", client], [
      "the shell",
      shell,
    ]]
  ) {
    assertStringIncludes(text, built.id, name + " carries the build id");
    assertEquals(
      text.includes("__LOOM_WORKER_BUILD__"),
      false,
      name + " still holds the placeholder the stamp replaces",
    );
  }
});

Deno.test("door: a redirect from loomd reaches the phone as a redirect", async () => {
  let seen: RequestInit | undefined;
  const door = loopbackDoor(1, {
    fetch: (_url: unknown, init?: RequestInit) => {
      seen = init;
      return Promise.resolve(new Response(null, { status: 301, headers: { location: "/app/x/" } }));
    },
  } as never);
  const answer = await door({
    head: { method: "GET", target: "/app/x", headers: {} },
    body: new Uint8Array(0),
    signal: new AbortController().signal,
  } as never);
  assertEquals(seen?.redirect, "manual");
  assertEquals(answer.head.status, 301);
  assertEquals(answer.head.headers["location"], "/app/x/");
});
