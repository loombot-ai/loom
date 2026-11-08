// loombot's page script, as the fake-DOM tests run it.
//
// **THE CODE IS REAL MODULES NOW** (`client/`), bundled by the same builder that writes what is served
// (`tools/page_build.ts`), and these are the two bundles a page test drives: the session page's whole
// script, and the PANEL ALONE -- which is what `/` and `/settings` load, and what a test of the chrome
// wants (a script with no conversation in it at all).
//
// `minify: false` IS THE POINT: the served bytes are minified, and a test wants the code it can read, name
// and call -- `new Function(..., PANEL_JS + "; return { drawPanel };")` depends on a NAME surviving, which
// is exactly why the build does not let esbuild mangle a page's top-level names.
//
// `devOnly: true` IS THE SUPERSET: the dev-only control is IN these bytes, so a test of it runs, and no
// test can pass here on a name the dev daemon would not have. What is served to a RELEASE is a different
// question, asked of the artifact itself by `tests/loombot_page_assets_test.ts`.
import { ENTRIES } from "../loombot/page_assets.ts";
// THE PAGE-TO-MODULE WALK THE GATE USES, so a source concatenation here cannot disagree with what the
// build bundles and the gate checks: one list of entry points, one walk.
import { pageModules } from "../loombot/page_script_names.ts";
import { clientBundle, withoutExports } from "../tools/page_build.ts";

/** A client entry point, named the way `ENTRIES` names it, as an absolute path from this file. */
const entry = (path: string) => new URL("../" + path, import.meta.url).pathname;

/**
 * THE SESSION PAGE'S SCRIPT: `client/pages/session.js` and everything it imports -- the panel and its
 * chrome, the door's own half, the markdown renderer, the parser and the KaTeX reader.
 */
export const SESSION_JS = await clientBundle({
  entry: entry(ENTRIES.session),
  devOnly: true,
  minify: false,
});

/**
 * THE PANEL ALONE (`client/panel.js`): the chrome every page carries, and none of the conversation.
 *
 * ITS EXPORT STATEMENT IS DROPPED (`withoutExports`), because the panel IS a module with exports while a
 * PAGE'S ENTRY POINT has none -- so these are the panel's declarations as a page receives them, which is
 * what a script `new Function` can run. What a browser is served goes through one more pass than this
 * (`tools/page_build.ts` `served`), and asserts the same thing about the result.
 */
export const PANEL_JS = withoutExports(
  await clientBundle({ entry: entry("client/panel.js"), devOnly: true, minify: false }),
);

/**
 * THE SESSION PAGE WITH ITS LINK QUESTION UNDER A TEST'S CONTROL (`tests/fixtures/platform_link_stub.js`).
 *
 * THE SAME SUBSTITUTION THE RELAY'S BUILD MAKES, and the same mechanic: esbuild's `onResolve` decides what
 * `./platform.js` means before a byte is emitted (`tools/client_build.ts` `PLATFORM_SEAM`). What differs
 * between the two homes and cannot be faked from outside the page is ONE question - "is the link dead" - so a
 * test of the send retry (cards a642 / c1de) hands the page a platform whose answer it can move, and the page
 * under it is the real `client/conversation.js`. The stub lives in `tests/fixtures/` and re-exports the real
 * local platform for everything else, so nothing else about the page changes.
 *
 * A BUILD OF ITS OWN rather than an option on `runPage`: the substitution happens at bundle time, so the
 * page that reaches a browser and the page this test runs differ in exactly the one module, and neither can
 * silently pick up the other's bytes.
 */
export const SESSION_LINK_STUB_JS = await clientBundle({
  entry: entry(ENTRIES.session),
  devOnly: true,
  minify: false,
  alias: { "./platform.js": new URL("./fixtures/platform_link_stub.js", import.meta.url).pathname },
});

/**
 * THE SESSION PAGE'S MODULE SOURCES, concatenated, dependencies first: what the page's code IS, before a
 * bundler has printed it.
 *
 * A TEST THAT READS A NAME WANTS THIS, AND ONE THAT RUNS THE PAGE WANTS `SESSION_JS`, because the two differ
 * in ways that have nothing to do with the code: the bundler renames a local that would collide with a name
 * another module of the same bundle declares (`said` became `said2` in `drawPanelMark`, which is how this
 * export came to exist), prints `var` for a top-level `const`, drops every comment, and normalises quotes.
 * An assertion about the SOURCE's own words belongs against the source.
 */
export const SESSION_SRC = sources(ENTRIES.session);

/** A page's modules, concatenated, dependencies first. */
function sources(entryPoint: string): string {
  return pageModules(entryPoint)
    .map((path) => Deno.readTextFileSync(new URL("../" + path, import.meta.url)))
    .join("\n");
}

/**
 * THE PAGE'S MARKUP AND ITS SCRIPT SOURCE, which are two different objects now: the document carries an
 * EMPTY `<script>` element (a seam `loombot/page_assets.ts` turns into a `<script src>`), so a test that
 * wants the code reads `SESSION_JS`.
 */
export const PAGE_SCRIPT = /<script type="module">([\s\S]*?)<\/script>/;

/**
 * A script body as `new Function` can take it: with no import or export statement anywhere in it.
 *
 * A body that still held one would not parse outside a module, which is the loud form of the failure the
 * build removes -- the page's script is ONE file with everything it needs already in it, so there is
 * nothing left to fetch on the boot path
 * (tracking:page-dies-silently-when-a-request-fails).
 */
export function withoutImports(body: string): string {
  if (/^[\t ]*(?:import|export)\b/m.test(body)) {
    throw new Error(
      "the page script carries an import or export statement: the page must arrive with nothing to fetch",
    );
  }
  return body;
}

/**
 * THE SCRIPT A SERVED DOCUMENT RUNS, WHEREVER IT LIVES: every script element's body in document order, with
 * a `src` fetched through `get`. A direct request is served the page's script as a separate file
 * (`loombot/page_assets.ts`), so a test that wants "what the browser runs" has to do what the browser does and
 * follow the link; the boot values come first, in their own element, as they do for a browser.
 */
export async function servedScript(
  html: string,
  get: (path: string) => Promise<string>,
): Promise<string> {
  let out = "";
  for (const m of html.matchAll(/<script([^>]*)>([\s\S]*?)<\/script>/g)) {
    const src = /\ssrc="([^"]+)"/.exec(m[1]);
    out += (src ? await get(src[1]) : m[2]) + "\n";
  }
  return out;
}
