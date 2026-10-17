/**
 * THE PHONE'S PAGE BUNDLE IS THE BYTES ITS SOURCES MAKE.
 *
 * WHY THIS LIVES HERE AND NOT BESIDE THE EDGE'S ASSETS (split 2026-10-17): esbuild writes a comment header
 * naming each module RELATIVE TO THE ENTRY POINT, so the same source built in two trees produces two
 * different byte strings (measured: `// relay/protocol.ts` here, `// ../../../../loom-worktrees/.../relay/
 * protocol.ts` from `loom-hq`). A committed artifact can therefore only be compared with a build FROM THE
 * TREE THAT COMMITS IT - and this one, `relay/peer/page.js`, is this tree's.
 *
 * WHAT IT CATCHES is the one failure a reader cannot see: a source edited without a rebuild, where the
 * artifact on disk is the old program and every other test is green.
 *
 * THE OTHER HALF OF WHAT USED TO BE HERE - the edge's two assets (`assets/index.html` and
 * `assets/client/index.html`) - is `loom-hq/apps/loom-relay/tests/relay_assets_test.ts`, because those files
 * are built there.
 */
import { assertEquals, assertStringIncludes } from "@std/assert";
import { type Build, renderBuild } from "../relay/peer/build.ts";
import { PAGE_BUNDLE } from "../relay/peer_page.ts";

Deno.test("the phone's page: the committed bundle is the bytes its sources make, and carries the build id", async () => {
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
  assertStringIncludes(PAGE_BUNDLE, built.id, "the page carries the build id");
  assertEquals(
    PAGE_BUNDLE.includes("__LOOM_WORKER_BUILD__"),
    false,
    "the page still holds the placeholder the stamp replaces",
  );
});
