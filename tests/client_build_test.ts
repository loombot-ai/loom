/**
 * THE RELAY CLIENT'S DOCUMENT NAMES THE LIBRARY THAT TYPESETS ITS MATHEMATICS, BESIDE ITSELF.
 *
 * WHY THIS TEST EXISTS. The relay client's document and the machine's own page are built from the SAME
 * `client/` modules and render markdown with the SAME renderer, and one line of that renderer reads a free
 * global: `client/katex.js` is `typeof katex === "undefined" ? null : katex`. The machine's page declares it
 * (`loomd/page_assets.ts` `BEFORE`: a file of its own, ahead of the page's script). The relay's build did
 * NOT, and nothing said so -- the document was well-formed, its bundle contained `mathInto` and
 * `renderToString`, and every formula arrived on screen as its own LaTeX source. Measured on the DEPLOYED
 * client in a real browser 2026-10-19 (card t20261019-055040-ef88): `.katex` 0, `<math>` 0, the money test
 * this file also guards was accidentally passing for the wrong reason -- the maths was never parsed at all.
 *
 * AND SINCE 2026-10-19 IT GUARDS THE SETTINGS VIEW TOO (card t20261019-055724-c662): this build makes ONE
 * document, that document carries the view the model control opens in place of a settings page this edge
 * cannot serve, the view's markup is the SAME bytes the machine's own settings page serves, and the
 * device controls are not in either the document or the bundle - which is how "the relay client cannot
 * kick loomd's paired devices" is a fact rather than a promise.
 *
 * SO THE ASSERTIONS ARE ABOUT A NAME AND A PLACE, not about a library that happens to exist somewhere:
 *
 *   the bytes     are KaTeX's own, byte for byte the ones `loomd/web_katex_js.ts` builds
 *   the name      is the hash of those bytes, so the file and the URL cannot disagree about what it is
 *   the URL       is BESIDE the document, in the directory the edge serves
 *   the place     is BEFORE the page's own script, which is a module and runs after the document is parsed
 *   the sameness  is named by TWO homes: the machine's artifact carries the same hash
 *
 * The last one is the cheap proof that the two clients cannot drift into two different KaTeX: one hash
 * function, one set of bytes, and a hash in the name on both sides.
 */
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { CLIENT_ASSET_PREFIX, remoteClient } from "../tools/client_build.ts";
import { hashOf, withoutComments } from "../tools/page_build.ts";
import { MODEL_SECTION } from "../shared/settings_view.ts";
import { KATEX_JS, KATEX_PATH } from "../loomd/web_katex_js.ts";
import ARTIFACT from "../loomd/page_assets.json" with { type: "json" };

Deno.test("the relay client: the document names KaTeX beside it, ahead of its own script", async () => {
  const built = await remoteClient();
  const doc = built.documents.session;
  const lib = built.libs.katex;
  assert(lib !== undefined, "the relay client's build carries no library at all");

  // THE BYTES ARE THE VENDORED FILE, through the one builder both homes read.
  assertEquals(lib.source, KATEX_PATH, "the library must come from the vendored file");
  assertEquals(
    lib.text,
    KATEX_JS,
    "the relay client's library is not the bytes loomd/web_katex_js.ts builds",
  );
  assertStringIncludes(lib.text, "__domTree", "the library's own bytes are in that file");

  // THE NAME IS THE HASH OF THE BYTES, WHICH IS WHAT MAKES THE URL A PROMISE.
  assertEquals(lib.url, CLIENT_ASSET_PREFIX + lib.asset, "the URL is the file, under the prefix");
  assertEquals(
    lib.asset,
    "katex." + (await hashOf(lib.text)) + ".js",
    "the file's name does not carry the hash of its own bytes",
  );
  assertEquals(
    lib.asset,
    "katex." + ARTIFACT.libs.katex.asset.hash + ".js",
    "the two homes serve the same KaTeX under two different names -- they have drifted",
  );

  // THE PLACE: after the document's own markup, before the page's script, which is a module -- so a classic
  // script written first has always run first (`loomd/page_assets.ts` `BEFORE` argues it at length).
  assertStringIncludes(
    doc,
    '<script src="' + lib.url + '"></script>',
    "the relay client's document does not name the library",
  );
  const at = doc.indexOf(lib.url);
  assert(
    at > doc.indexOf("</style>"),
    "the library is named inside the document's own style/markup",
  );
  const pageScript = doc.indexOf('<script type="module">');
  assert(pageScript > 0, "the relay client's document carries no module script of its own");
  assert(
    at < pageScript,
    "the library is named AFTER the page's own script, which is a module: it would declare nothing",
  );

  // AND THERE IS EXACTLY ONE DOCUMENT, WHICH IS THE PAGE THIS BUILD MAKES (2026-10-19, card
  // t20261019-055724-c662). It used to build three - session, `home` and `settings` - and the edge serves
  // ONE: `loom-hq` `apps/loom-relay/build.ts` writes `documents.session` to the only document in its asset
  // directory, and its own test refuses a second `.html` beside it. The two nothing served are GONE, and
  // what replaced the one that mattered is the settings view below.
  assertEquals(
    Object.keys(built.documents),
    ["session"],
    "the relay build is making a page nothing on this edge serves",
  );

  // THE SETTINGS VIEW IS IN THIS DOCUMENT: the RELAY CLIENT's model control opens it, because this origin
  // has no settings page to walk to (its `/settings` is the URL rule's 404 - see
  // `apps/loom-relay/tests/relay_migration_test.ts`).
  assertStringIncludes(
    doc,
    '<div id="settingsview" class="viewscrim shut">',
    "the relay client's document carries no settings view",
  );
  // AND IT SHIPS CLOSED: `shut` is the class the client toggles, and a `hidden` attribute would lose to
  // the CSS rule (`.viewscrim` is display:flex - the same argument `.modelscrim` makes), which is why the
  // assertion above names the whole opening tag rather than the id alone.
  const viewAt = doc.indexOf('<div id="settingsview"');
  // THE MODEL SECTION IN IT IS THE ONE THE MACHINE'S OWN SETTINGS PAGE CARRIES, byte for byte: one
  // definition, in `shared/settings_view.ts`, interpolated by `loomd/settings_page.ts` on the local side
  // and by this build here. A second copy of that markup is how the two homes would come to disagree about
  // what a provider form is. (The comments are stripped on both paths - `withoutComments` - so the bytes
  // compared here are the ones a browser gets.)
  assertStringIncludes(
    doc,
    withoutComments(MODEL_SECTION),
    "the relay client's settings view is not the markup the local settings page serves",
  );
  // AND THE DEVICES ARE NOT IN IT, which is the answer to the one caveat in that decision: revoking a
  // paired device is the MACHINE's act, and this build has no device UI at all - `LOOM_CAPS_DEVICES` folds
  // the whole section out of the bundle, so what `settingsdevices` names here is a CSS rule and not a
  // control. The route is unreachable from this page's bytes rather than merely undrawn.
  for (const gone of ['id="settingsdevices"', 'id="devlist"', "/apis/devices"]) {
    assertEquals(
      doc.includes(gone) || built.scripts.app.includes(gone),
      false,
      "the relay client can reach a device control: " + gone,
    );
  }

  // IT SITS AFTER THE PANEL AND SCRIM AND BEFORE THE SCRIPT, and the order is load-bearing rather than
  // tidy: this page sets no z-index anywhere, so a box that comes later paints over an earlier one
  // (`tests/web_test.ts` pins the zero), and the client is what opens it.
  assert(viewAt > doc.indexOf('<div id="scrim">'), "the settings view comes before the scrim");
  assert(viewAt < pageScript, "the settings view is written after the page's own script");

  // THE DOCUMENT STILL CARRIES ITS OWN BUNDLE, which is the rule this build had before the library arrived:
  // the edge's asset layer was reached with one file, and the document's script is that file's content.
  const parts = doc.slice(pageScript);
  assert(parts.length > built.scripts.app.length, "the document lost its inline script");
  assertStringIncludes(parts, "mathInto", "the session script is not the built bundle");
});
