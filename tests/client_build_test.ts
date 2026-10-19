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
import { hashOf } from "../tools/page_build.ts";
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

  // AND ONLY THE SESSION PAGE NAMES ONE: the home and settings documents carry no mathematics at all.
  for (const kind of ["home", "settings"]) {
    assertEquals(
      built.documents[kind].includes("/client/katex."),
      false,
      kind + " names a library it has no use for",
    );
  }

  // THE DOCUMENT STILL CARRIES ITS OWN BUNDLE, which is the rule this build had before the library arrived:
  // the edge's asset layer was reached with one file, and the document's script is that file's content.
  const parts = doc.slice(pageScript);
  assert(parts.length > built.scripts.app.length, "the document lost its inline script");
  assertStringIncludes(parts, "mathInto", "the session script is not the built bundle");
});
