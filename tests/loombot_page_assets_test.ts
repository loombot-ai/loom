// The pages' script and style as served files: built at build time, committed, and linked from the document. `loombot/page_assets.ts` is the runtime half, `tools/page_build.ts` the build.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { join } from "@std/path";
import {
  ARTIFACT_PATH,
  renderAssets,
  renderJson,
  splitDocument,
  withoutComments,
} from "../tools/page_build.ts";
import {
  ASSET_PREFIX,
  assetResponse,
  type PageAssets,
  servedPage,
} from "../loombot/page_assets.ts";
import { PAGE } from "../shared/web_page_html.ts";
import { accountBlock, SIGNED_OUT } from "../shared/account_line.ts";
import { CONSENT_ACCOUNT_SLOT, MACHINE_SETTINGS_PAGE } from "../shared/settings_view.ts";
// THE PRIVATE-INFO PAGE IS THE THIRD THING THE BUILD INSERTS (2026-11-24), and it is the machine's alone:
// `tools/page_build.ts` puts it in `between` beside the sheet, and the edge's document has neither.
import { KATEX_JS, KATEX_PATH } from "../loombot/web_katex_js.ts";
import { Registry } from "../loombot/registry.ts";
import { serveRegistry } from "../loombot/serve.ts";
import { AUTH, sessionCookie } from "./authed.ts";
import { resolveProd } from "../loom/flags.ts";
import { servedScript } from "./page_script.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

const committed = JSON.parse(await Deno.readTextFile(ARTIFACT_PATH)) as PageAssets;
// ONE DOCUMENT, ONE SKETCH (2026-10-23, card t20261022-t20261023-024629-d583): `/`, `/session/<id>` and the three
// settings addresses are this one page, so there is nothing here to loop over and `PAGES` is gone. The tests
// below that walked the loop now walk the document, and the ones about the SHEET are in
// `tests/settings_sheet_test.ts`.
const DOC = "session";

Deno.test("page assets: the committed artifact is the bytes the sources make, or this test fails", async () => {
  const rebuilt = renderJson(await renderAssets());
  assertEquals(
    rebuilt === await Deno.readTextFile(ARTIFACT_PATH),
    true,
    "loombot/page_assets.json is stale: run `deno run -A tools/page_build.ts`",
  );
});

Deno.test("page assets: each sheet's braces balance, because one stray one kills every rule after it", () => {
  // **A CSS SYNTAX ERROR IS SILENT AND TOTAL** (measured 2026-12-08): a refactor of `shared/panel.css` left two
  // extra `}` in it, and every rule after them stopped applying - the file viewer's buttons fell back to the
  // user agent's boxes and its picker became an empty native box, on a page nobody had touched. NOTHING FAILED:
  // the artifact was rebuilt, its hash was right, `web_test` was green - a stylesheet with a syntax error is
  // simply truncated by the parser, and no assertion noticed.
  // THIS IS THE CHEAP HALF OF NOTICING: a sheet's braces must balance. It cannot tell a misplaced rule from a
  // correct one, and it does not try; what it catches is the whole sheet dying, which is what happened.
  const sheets: Array<[string, { text: string }]> = [
    ["product", committed.css.product as { text: string }],
    ["panel", committed.css.panel as { text: string }],
  ];
  for (const [name, sheet] of sheets) {
    const opens = (sheet.text.match(/\{/g) ?? []).length;
    const closes = (sheet.text.match(/\}/g) ?? []).length;
    assertEquals(
      opens,
      closes,
      name + ".css has " + opens + " `{` and " + closes +
        " `}`: a sheet that does not balance is truncated " +
        "by the parser at the first stray one, and every rule after it is gone",
    );
  }
});

Deno.test("page assets: every file's URL carries the hash of its own bytes", async () => {
  const all = [
    // **BOTH SHEETS** (2026-12-05): each is its own file with its own hash in the URL.
    committed.css.product,
    committed.css.panel,
    ...Object.values(committed.scripts).flatMap((v) => [v.dev, v.release]),
    // THE LIBRARIES TOO: they are files this daemon serves, with a hash in the URL, and the day one of
    // them is built with a transform in front of it is the day this loop has to be told.
    ...Object.values(committed.libs).map((l) => l.asset),
  ];
  for (const a of all) {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(a.text));
    const hex = Array.from(
      new Uint8Array(digest).slice(0, 8),
      (b) => b.toString(16).padStart(2, "0"),
    )
      .join("");
    assertEquals(a.hash, hex);
    assert(!/<\/script|<\/style|<!--/i.test(a.text), "a file could end or reopen its element");
  }
  // **THE NAME IS STABLE AND THE HASH IS THE VALIDATOR** (2026-12-12, card d2a8, the owner's decision A). This
  // block asserted `public, max-age=31536000, immutable` on a name carrying the hash. What it asserts now is the
  // one policy every asset on every surface follows, and the 304 is the part that has to be seen: a stable name
  // with no validator would be a page with yesterday's bytes.
  const url = ASSET_PREFIX + "session.js";
  const first = assetResponse(url, new Request("http://x/"));
  assertEquals(first?.status, 200);
  assertEquals(first?.headers.get("cache-control"), "public, max-age=0, must-revalidate");
  assertStringIncludes(first?.headers.get("content-type") ?? "", "text/javascript");
  const etag = first?.headers.get("etag") ?? "";
  assertEquals(
    etag,
    '"' + committed.scripts.session.release.hash + '"',
    "the validator is the content hash",
  );
  await first?.body?.cancel();

  const second = assetResponse(
    url,
    new Request("http://x/", { headers: { "if-none-match": etag } }),
  );
  assertEquals(second?.status, 304, "a copy the browser already holds costs a 304 and no body");
  assertEquals(await second?.text(), "", "and the 304 carries no body");

  const stale = assetResponse(
    url,
    new Request("http://x/", { headers: { "if-none-match": '"0000"' } }),
  );
  assertEquals(stale?.status, 200, "a validator that does not match is answered with the file");
  await stale?.body?.cancel();

  // A FILE THIS BUILD NO LONGER MAKES: the settings page's own bundle, whose name a browser may still have in
  // a tab from before 2026-10-23. It must be a 404 rather than "the current file".
  assertEquals(assetResponse(ASSET_PREFIX + "settings.js", new Request("http://x/")), null);
  assertEquals(assetResponse(ASSET_PREFIX + "nothing.png", new Request("http://x/")), null);
});

/**
 * THE LIBRARY, ON ITS OWN (2026-10-14). It used to be interpolated into the session page's script, which made
 * that script 340,957 bytes and made any edit to the page a re-download of KaTeX on a phone. The proof that
 * the bytes MOVED rather than went away is two-sided: they are not in the page's script, and they are in a
 * file of their own, byte for byte the ones `web_katex_js.ts` builds.
 */
Deno.test("page assets: the library is a file of its own, not a bigger page script", () => {
  const katex = committed.libs.katex;
  assertEquals(katex.source, KATEX_PATH, "the artifact says where the bytes come from");
  assertEquals(
    katex.asset.text,
    KATEX_JS,
    "the served file is the one web_katex_js.ts builds, byte for byte -- which is what lets the rigs and the gate read the same bytes the browser does",
  );
  assertStringIncludes(katex.asset.text, "__domTree", "the library's own bytes are in that file");
  const session = committed.scripts.session.release.text;
  assert(!session.includes("__domTree"), "and not in the page's script any more");
  // **THE BYTE CEILING IS DELETED** (owner, 2026-12-18: "这种没必要的测试能删就删"). It was a number that every real
  // change had to raise - the comment above it recorded six raises - and what it claimed to catch is caught
  // exactly, one line up: a LIBRARY arriving is `__domTree` appearing in this script, and that assertion names it.
  // A ceiling that has to be edited by the change it is meant to police is a budget nobody reads.
});

Deno.test("page assets: the build keeps what the page calls by name, drops the boot lines and the prose", () => {
  const session = committed.scripts.session.release.text;
  for (const name of ["function drawPanel", "function refreshPanel", "function panelFirstPaint"]) {
    assertStringIncludes(session, name);
  }
  for (const { dev, release } of Object.values(committed.scripts)) {
    for (const a of [dev, release]) {
      assert(
        !/PANEL_BOOT\s*=|PROVIDER_BOOT\s*=/.test(a.text),
        "a file must not set what the page writes",
      );
      assert(!a.text.includes("loombot-dev-only"), "the region markers are comments, and gone");
      assert(!a.text.includes("THE PANEL'S"), "no prose");
    }
    assertStringIncludes(dev.text, "Stop loom", "the dev file carries the close control");
    assert(!release.text.includes("Stop loom"), "the release file does not");
  }
  // **THE CEILING MOVED ONCE, AND THIS IS THE ONCE** (2026-11-26): the type scale added six class rules and one
  // control-font rule to a sheet that was 29,535 bytes — the page now names its four sizes instead of each element
  // picking one. It is still a MINIFIED sheet being counted, and a byte budget that never moves is a budget nobody
  // is watching.
  // AND IT MOVED WITH THE SHEET (2026-11-27): 33,000 -> 35,000 for the card, its action row and the five [hidden]
  // lines a mode needs; measured 34,030 bytes minified.
  // **TWO SHEETS NOW** (2026-12-05): the product vocabulary and the panel shell, each its own file. The
  // budget is the pair together, which is what a page downloads.
  const bytes = committed.css.product.text.length + committed.css.panel.text.length;
  assert(bytes < 55_000, "the two sheets are minified: " + bytes + " bytes");
});

Deno.test("page assets: a BUNDLE's document links the release file, and a checkout's the dev one", () => {
  // **THE CHOICE, WHICH IS WHAT WAS WRONG** (card t20261029-013212-1c76). The artifact was fine: it carries
  // both halves, and the release one has no control in it — the test above says so, and it passed all along.
  // What an installed 0.3.2 did was LINK THE OTHER ONE, because a release that exported nothing was read as
  // "no decision". So this asks the question the daemon asks — `resolveProd` -> `closeable`
  // (`loombot/serve.ts`, `loombot/routes.ts`) -> `servedPage` — in the two shapes it runs in, and reads the
  // answer off the document each one would hand a browser.
  const closeableIn = (bundled: boolean) => resolveProd(undefined, bundled) !== true;
  assertEquals(closeableIn(true), false, "an installed bundle is a release: no dev-only close");
  assertEquals(closeableIn(false), true, "a checkout keeps the control — that is the feature");
  const releaseDoc = servedPage({ rows: [], provider: null, closeable: closeableIn(true) });
  const devDoc = servedPage({ rows: [], provider: null, closeable: closeableIn(false) });
  const devFile = committed.scripts.session.dev;
  const releaseFile = committed.scripts.session.release;
  // **TWO NAMES, not two hashes** (2026-12-12): while the name was the content hash, "the halves are two files"
  // was a fact about the URL. A stable name collapses the two onto one address unless something keeps them apart,
  // and the release variant - written second - would win, so a checkout would serve a page with no close control
  // (measured: `tests/loombot_close_test.ts` failed exactly there). The dev build's name carries `.dev`.
  assert(devFile.hash !== releaseFile.hash, "the halves are two files");
  assertStringIncludes(releaseDoc, ASSET_PREFIX + DOC + ".js");
  assertStringIncludes(devDoc, ASSET_PREFIX + DOC + ".dev.js");
  assert(
    !releaseDoc.includes(ASSET_PREFIX + DOC + ".dev.js"),
    "a release page must not link the dev build",
  );
  // AND THE BYTES EACH ONE LINKS, in both directions: "a release has no control" is also satisfied by a build
  // that LOST the feature, so the dev file is asserted to carry it.
  assertStringIncludes(devFile.text, "Stop loom", "a dev build's bytes carry the control");
  assert(!releaseFile.text.includes("Stop loom"), "a release build's bytes do not");
});

Deno.test("page assets: a direct request links the files and the document stays small and uncached-as-immutable", () => {
  {
    const html = servedPage({ rows: [], provider: null, closeable: false });
    assertStringIncludes(
      html,
      'href="' + ASSET_PREFIX + "product.css",
    );
    assertStringIncludes(
      html,
      'href="' + ASSET_PREFIX + "panel.css",
    );
    assertStringIncludes(html, 'src="' + ASSET_PREFIX + "session.js");
    // AND THE LIBRARY, ON THE ONE PAGE THAT NEEDS IT -- BEFORE its own script. The order is the whole
    // reason this is a tag and not an import: the page's script is a module and runs after the document is
    // parsed, and this is the file that defines the name `katex` it reads.
    const lib = '<script src="' + ASSET_PREFIX + "katex.js" + '"></script>';
    assertEquals(html.includes(lib), true, "the document loads the library: " + html);
    assert(
      html.indexOf(lib) < html.indexOf('src="' + ASSET_PREFIX + "session"),
      "the library must be named BEFORE the page's script, not after it",
    );
    // **THE DOCUMENT GREW BY THE SHEET** (card t20261022-t20261023-024629-d583): the settings markup is in it
    // whether the sheet is open or shut, because that is what "the sheet wins everywhere" costs - and the number
    // is here so the cost is a number rather than a feeling. Measured at the change, on the same machine before
    // and after: 5,967 bytes for `/` with no model configured (the old build, and the empty state was NOT
    // visible in it) and 10,359 after (the sheet open in the bytes, the empty state readable with no script).
    // The sheet's share is the 4,413 bytes `tests/settings_sheet_test.ts` counts for the markup.
    // The SAME bytes are served at `/`, `/session/<id>` and the three settings addresses.
    assert(html.length < 20_000, "the document is " + html.length + " bytes");
    assert(!html.includes("<style"), "no inline sheet");
    assert(!html.includes("<!--"), "no comments");
    assertStringIncludes(html, "var PANEL_BOOT = []");
    assertStringIncludes(html, "loomScriptFailed", "a script that did not load says so");
    // THE SCRIPT ELEMENT IS A MODULE, which is what makes the page's code run after the document is parsed -
    // and the sheet's markup is in the document before that.
    assertEquals(/<script type="module" src=/.test(html), true);
  }
});

Deno.test("page assets: every document ends with exactly ONE </body></html>, and the artifact says the same", () => {
  // 14 BYTES, IN BOTH BUILDS (2026-10-19, card t20261019-091518-e8a3): `PAGE` and `settingsPage()` each
  // ended their body with a tail of its own on top of the one `documentShell` appends, so `session` and
  // `settings` ended `</script></body></html></body></html>` -- which is what the committed
  // `loombot/page_assets.json` carried, and what the relay client's committed document carried through
  // `PAGE`. A browser repairs a doubled tail, so nothing ever failed: the artifact a deploy uploads was
  // simply not well formed, and NOTHING IN THE TREE SAID SO. This is the assertion that says so, and it
  // is written against what the daemon SERVES rather than against the sources, so it holds for a tail
  // that moves into `servedPage` as much as for one that came back into a page's body.
  const countOf = (s: string, needle: string) => s.split(needle).length - 1;
  {
    const kind = DOC;
    const authored = PAGE;
    // THE BUILDER'S OWN DOCUMENT, which is the half `servedPage` cannot speak for: `servedPage` reads
    // `ASSETS`, the COMMITTED artifact, so a builder that started doubling the tail again would leave the
    // served-document assertions above GREEN -- measured, not guessed: with the tail doubled inside
    // `documentShell`'s own return as a mutation check, this test passed and only the staleness assertion
    // went red. `splitDocument` on the LIVE source is what makes the builder itself the subject, and its
    // `tail` is the bytes the artifact stores verbatim.
    // AND THE COUNT IS TAKEN ON THE COMMENT-STRIPPED MARKUP, NOT ON THE SOURCE, which is the first thing
    // this test got wrong: a page's own comments legitimately carry the literal (the note beside the
    // script seam says a second `</body></html>` there is what shipped the doubled tail), and `page_build`
    // strips them (`withoutComments`, in `skeleton`) so the artifact never carries one.
    const parts = splitDocument(authored);
    const markup = withoutComments(parts.head + parts.between + parts.tail);
    assertEquals(
      withoutComments(parts.tail),
      "</body></html>",
      kind + ": the builder's own tail is wrong",
    );
    assertEquals(countOf(markup, "</body>"), 1, kind + ": the authored document closes twice");
    assertEquals(countOf(markup, "</html>"), 1, kind + ": the authored document closes twice");
    const served = servedPage({ rows: [], provider: null, closeable: false });
    assertEquals(countOf(served, "</body>"), 1, kind + ": </body> is written more than once");
    assertEquals(countOf(served, "</html>"), 1, kind + ": </html> is written more than once");
    assert(
      served.endsWith("</body></html>"),
      kind + " does not end on its tail: " + served.slice(-60),
    );
    // AND THE COMMITTED SKETCH IS HELD TO THE SAME BYTES: `servedPage` puts `skeleton.tail` in verbatim, so
    // this is where a tail that is not even the right SHAPE (not just a doubled one) fails, and where the
    // artifact the deploy uploads is checked rather than only the document built from it.
    assertEquals(
      committed.pages.session.tail,
      "</body></html>",
      kind + ": the artifact tail is wrong",
    );
  }
});
Deno.test("page assets: the rows are written in escaped", () => {
  const rows = [{ title: "a</script><!--\u2028x" }];
  const html = servedPage({
    rows,
    provider: { a: "</script>", empty: "</script>" },
    closeable: true,
  });
  const line = html.split("\n").find((l) => l.startsWith("var PANEL_BOOT = "))!;
  assert(!line.includes("</script") && !line.includes("<!--") && !line.includes("\u2028"));
  assertEquals(new Function(line + "; return PANEL_BOOT;")()[0].title, "a</script><!--\u2028x");
});

Deno.test("page assets: a document is cut at exactly one style and one script", () => {
  assertEquals(splitDocument("<html><style>a</style><script>b</script></html>").script, "b");
  for (const bad of ["<style>a</style>", "<style>a</style><script>b</script><script>c</script>"]) {
    let threw = false;
    try {
      splitDocument(bad);
    } catch {
      threw = true;
    }
    assert(threw, bad);
  }
});

Deno.test("page assets: served over HTTP - the files are immutable, the document is not, and a request that crossed the relay gets the same document", async () => {
  const root = await scratchDir("page_assets_");
  const home = join(root, "home");
  await Deno.mkdir(home, { recursive: true });
  const reg = new Registry({
    home,
    workdir: home,
    sessionOptions: () => ({
      maxContext: 100000,
      workdir: home,
      provider: "scripted:none",
      task: "",
      mode: "interactive",
    }),
  });
  const server = serveRegistry(reg, 0, { ...AUTH, scope: home, hostname: "127.0.0.1", home });
  const base = "http://127.0.0.1:" + (server.addr as Deno.NetAddr).port;
  const cookie = await sessionCookie(home);
  const get = async (path: string, headers: Record<string, string> = {}) =>
    await fetch(base + path, { headers: { cookie, ...headers } });
  try {
    for (const path of ["/", "/settings", "/session/anything"]) {
      const doc = await get(path);
      // NO-STORE RATHER THAN NO-CACHE, AND THE RELAY IS WHY: measured 2026-10-21, a document arrived
      // with `cache-control: no-cache` AND `cf-cache-status: HIT` and no `age` - the edge answered and
      // said nothing about how old its answer was, and it strips the ETag that would have made a
      // revalidation possible (relay_edge_document_test.ts carries that measurement). A document names
      // content-hashed files, so a stale one runs a build that has been deleted. `no-store` is the one
      // directive that survives the edge, and 6.8 KB a navigation is what it costs.
      assertEquals(doc.headers.get("cache-control"), "no-store");
      const html = await doc.text();
      const files = [...html.matchAll(/(?:href|src)="(\/assets\/[^"]+)"/g)].map((m) => m[1]);
      // A SHEET, A SCRIPT, AND THE LIBRARY AHEAD OF IT (`BEFORE` in loombot/page_assets.ts) -- and since
      // 2026-10-23 that is true of EVERY ADDRESS, `/settings` included: it used to be the settings page's own
      // document, which loaded no library and named a different script. Every one of them is a hashed,
      // immutable file, and the files are the same whether the request came through the relay or straight to
      // this daemon. A page that stops loading the library (or starts) changes this number, which is what it
      // is for.
      // **TWO SHEETS NOW** (2026-12-05): the vocabulary and the shell, then the script and the library.
      assertEquals(files.length, 4, path + " names two sheets, its script and the library");
      for (const f of files) {
        const res = await get(f);
        assertEquals(res.status, 200, f);
        assertEquals(res.headers.get("cache-control"), "public, max-age=0, must-revalidate");
        await res.body?.cancel();
      }
      const script = await servedScript(html, async (p) => await (await get(p)).text());
      assertStringIncludes(script, "function drawPanel");

      // THE RELAY DOES NOT CHANGE THE DOCUMENT: the phone's service worker carries the files, so the page
      // that crossed the relay names the same two files as the one that did not.
      assertEquals(await (await get(path, { "x-loom-via": "relay" })).text(), html);
    }
    const missing = await get(ASSET_PREFIX + "home.0000000000000000.js");
    assertEquals(missing.status, 404);
    await missing.body?.cancel();
    // **THE PAGE ASSETS ARE OUTSIDE THE DOOR** (2026-12-11, card 5a4f - the owner's decision, option C).
    // This assertion read `401` and said "the files are behind the same door as the pages". The owner's question
    // was the one that moved it: what does the door protect? Not the front end's code - loom is a public AGPL
    // repository and every byte here is a build output of it. The door protects USE: no session, no sessions, no
    // transcripts, no files on disk. So an anonymous GET of a built file answers the file, and what must still
    // 401 is the document that names it - which is the assertion one line below this one, and the one that keeps
    // this trade honest.
    const anon = await fetch(base + files0());
    assertEquals(
      anon.status,
      200,
      "a built file answered something other than itself to an anonymous GET",
    );
    anon.body?.cancel();
    await anon.body?.cancel();
  } finally {
    await server.shutdown();
    await reg.closeAll();
    await Deno.remove(root, { recursive: true }).catch(() => {});
  }
});

function files0(): string {
  return ASSET_PREFIX + "session.js";
}

Deno.test("page assets: the daemon's markup has every element the authored page has, and no unfilled slot", () => {
  const ids = (html: string) => [...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]).sort();
  {
    const served = servedPage({
      rows: [],
      provider: null,
      closeable: false,
    });
    const authored = splitDocument(PAGE);
    // THE ACCOUNT BLOCK IS THE ONE THING THE SKETCH CANNOT KNOW: it states whether THIS MACHINE is
    // signed in, which is a fact of the request (shared/account_line.ts). So the ids are compared with the
    // account line held out, and then asserted to be PRESENT in what the daemon serves -- which is the
    // property this test is actually about: the daemon adds the request's own markup and LOSES nothing the
    // authored page had. (Before 2026-10-14 the line lived on the home page and the equality held only
    // because both sides happened to render the signed-out shape.)
    //
    // **THE SETTINGS PAGE IS THE SECOND THING IT ADDS** (2026-11-24; it was a sheet, 2026-10-23): its markup is
    // inserted by the BUILD (`tools/page_build.ts`, `MACHINE_SETTINGS_PAGE`) into the drawer's own slot, so it is in
    // the artifact's `between` and not in `PAGE`. The equality therefore holds once the page's own ids are held out
    // as well - and those are asserted to be there, so "held out" cannot become "lost" quietly.
    const pageIds = new Set(ids(withoutComments(MACHINE_SETTINGS_PAGE)));
    assert(pageIds.has("piiname") && pageIds.has("piivalue") && pageIds.has("piilist"));
    assert(pageIds.has("settingspage") && pageIds.has("devlist") && pageIds.has("provempty"));
    // AND THE ACCOUNT ROW'S IDS ARE THE ROW'S OWN (`#acctline` the form, `#acctbtn` the press, `#accterr` the one
    // line a failed press leaves): read from the module rather than listed here, so this list cannot drift from
    // the markup the daemon fills the slot with.
    const rowIds = new Set(ids(accountBlock(SIGNED_OUT)));
    // `#acctwhy` is the one sentence an UNSIGNED machine gets under that row (2026-11-26), and it is a request's own
    // fact like the rest of the row: the build's sketch holds the slot, never the words.
    assert(
      rowIds.has("acctline") && rowIds.has("acctbtn") && rowIds.has("accterr") &&
        rowIds.has("acctwhy"),
    );
    const rest = (html: string) => ids(html).filter((id) => !rowIds.has(id) && !pageIds.has(id));
    assertEquals(rest(served), rest(authored.head + authored.between + authored.tail));
    assert(served.includes('id="acctline"'), "the account line is in what the daemon serves");
    assert(!served.includes("\u0000"), "the slot is filled");
    // **AND THE TWO SLOTS THE PAGE'S OWN STATE IS RENDERED INTO ARE FILLED**: this workdir's traces record (rendered,
    // not a token, in both directions) and the account service's address for the one link it carries. A document that
    // shipped the raw slot would say "whether uploading is on is a fact about the machine" in the middle of a
    // sentence, or carry a link to `{{settings-consent-account}}/account/traces`.
    assertStringIncludes(
      served,
      'id="consentstate" class="fieldcol" data-consent=',
      "the traces record is rendered into the page",
    );
    assert(!served.includes(CONSENT_ACCOUNT_SLOT), "the traces block's account link is filled");
    // AND THE PAGE SHIPS SHUT, one press in: the drawer's own page is what a document arrives showing, and a model
    // with nothing configured says so in the page's own model block rather than by opening anything.
    assertStringIncludes(
      served,
      '<div id="settingspage" class="settingspage" hidden>',
      "every address draws the settings page shut",
    );
    assertStringIncludes(
      servedPage({ rows: [], provider: { empty: "no model" }, closeable: false }),
      '<div id="settingspage" class="settingspage" hidden>',
      "no model configured: the page is still shut, and its own block says why",
    );
  }
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
