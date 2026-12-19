// WHERE THE PANEL SENDS A PERSON WHEN IT LEAVES A SESSION, ASSERTED ON BOTH BUILDS (the owner, 2026-11-06).
//
// THE REPORT: he deleted a session, and the page that followed was the relay's generic document - "Nothing is
// served at this path". The cause was one address: `client/panel.js` navigated to `/` after deleting the
// session the page was showing, and `/` is a machine's home on loombot's own host and NOBODY'S on the edge,
// where the panel is at `/server/<device>/` and the root is deliberately not in `run_worker_first`.
//
// WHY THIS TEST IS OVER BYTES RATHER THAN OVER A PRESSED BUTTON, said plainly because the difference matters.
// On the MACHINE's build `platform.appAddress` answers `/` - so the machine's own end-to-end test
// (`tests/loombot_panel_test.ts`, "deleting the session you are in goes home") is green before AND after this
// fix, and cannot see the bug at all. The relay's build is where `/` is wrong, and the only way to that
// build is the bundle the edge serves: `remoteClient()` is the same builder the relay's `build.ts` runs. So
// the RULE - the page's own home comes from the platform, never from a literal - is pinned on both bundles,
// and the browser half (the address a real delete lands on) is `test/browser-test/lib/delete_session.ts`.
import { assert, assertStringIncludes } from "@std/assert";
import { remoteClient } from "../tools/client_build.ts";
import { PANEL_JS } from "./page_script.ts";

/**
 * The composition, as the BUNDLE spells it: esbuild inlines the platform's namespace, so the source's
 * `platform.appAddress(deviceMount())` reaches the bytes as `appAddress(deviceMount())` - which is what a
 * test over the served bytes can see, and what both homes' builds carry.
 */
const COMPOSITION = "appAddress(deviceMount())";

/** A bare `location.href = "/"` - the machine's home written where the edge's home was meant. */
const BARE_HOME = /location\.href = "\/"/;

Deno.test("the machine's panel asks the platform where home is, and never spells it", () => {
  assertStringIncludes(PANEL_JS, COMPOSITION);
  assertStringIncludes(PANEL_JS, 'return panelHomeAddress() + "?" + PANEL_MSG_PARAM');
  assert(
    !BARE_HOME.test(PANEL_JS),
    "the machine's panel navigates to a bare \"/\": that is the machine's home spelled as a constant, and " +
      "on the edge it is a path nobody serves - which is the page the owner landed on after a delete",
  );
});

Deno.test("the relay's own build carries the same composition", async () => {
  // MINIFY OFF, because what is asserted is a NAME (the panel's own `panelHomeAddress`, and the platform's
  // `appAddress`): a minified build renames them and would make this a test of esbuild.
  const built = await remoteClient(undefined, { minify: false });
  const script = built.files.script.text;
  assertStringIncludes(script, COMPOSITION);
  assertStringIncludes(script, "panelHomeAddress()");
  assert(
    !BARE_HOME.test(script),
    'the relay client navigates to a bare "/": the edge serves no page at its root, so that press lands on ' +
      "the asset layer's 404 document instead of the machine's panel",
  );
});
