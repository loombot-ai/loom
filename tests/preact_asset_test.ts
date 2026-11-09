// PREACT, AS THIS DAEMON SERVES IT (card t20261109-165042-d2e5): the path, the bytes, and the headers.
//
// THREE THINGS CAN DRIFT HERE and each one is a page that breaks in a way nobody can see from the code: the
// vendored file and the bytes module (a bump that only half happened), the URL and the version (a page's
// cached copy addressed by a name that now means something else), and the headers (a file at a URL that
// carries its version, served as if it could change).
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { rootUrl } from "../loom/root.ts";
import {
  PREACT_JS,
  PREACT_PATH,
  PREACT_URL,
  PREACT_VERSION,
  preactResponse,
} from "../loombot/preact_js.ts";

Deno.test("preact: the URL is the owner's path, and the version is its identity", () => {
  assertEquals(PREACT_URL, "/ui/preact-" + PREACT_VERSION + ".js");
  assert(PREACT_URL.startsWith("/ui/preact-"), "the shared path every page reuses");
  assertStringIncludes(PREACT_URL, PREACT_VERSION);
  // NOT A CDN, which is the whole reason the path is ours: nothing here may name another origin.
  assert(!/^https?:/.test(PREACT_URL), "the runtime must come from this origin");
});

Deno.test("preact: the bytes served are the bytes vendored", async () => {
  const vendored = await Deno.readTextFile(rootUrl(PREACT_PATH));
  assertEquals(PREACT_JS, vendored, "run `sh loombot/vendor/preact.sh`");
  // AND IT IS THE LIBRARY, not a placeholder: the build names its own version in the header the vendor
  // script writes, and it defines the global a classic script leaves behind.
  assertStringIncludes(PREACT_JS, "Preact " + PREACT_VERSION);
  assertStringIncludes(PREACT_JS, "self.preact=p");
});

Deno.test("preact: served immutable, as a script, and compressible", async () => {
  const res = preactResponse();
  assertEquals(res.status, 200);
  assertEquals(res.headers.get("content-type"), "text/javascript; charset=utf-8");
  assertEquals(res.headers.get("cache-control"), "public, max-age=31536000, immutable");
  assertEquals(res.headers.get("x-content-type-options"), "nosniff");
  assertEquals(await res.text(), PREACT_JS);
});
