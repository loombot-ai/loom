// loomd's page script, as the fake-DOM tests run it. The page's one script is a MODULE, and since
// 2026-09-30 it imports NOTHING: the markdown parser is inlined into it at assembly time
// (loomd/web_parser_js.ts), because a module's own static import is a request on the BOOT PATH, where one
// failure leaves a page that looks perfect and says nothing
// (tracking:page-dies-silently-when-a-request-fails). This rig used to drop that one import line and pass
// the parser in as a parameter; there is nothing left to drop, so what remains is the check -- and it is
// the same guard read from the other side.

/** The page's module script block; group 1 is its body. */
export const PAGE_SCRIPT = /<script type="module">([\s\S]*?)<\/script>/;

/**
 * A module script body as `new Function` can take it: with no import or export statement anywhere in
 * it.
 *
 * A body that still held one would not parse outside a module, which is the loud form of the failure the
 * inlining removes. Until the parser was inlined this function STRIPPED the import it had; a transform
 * that finds nothing to do can only go stale, so it is a check now.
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
 * (`loomd/page_assets.ts`), so a test that wants "what the browser runs" has to do what the browser does and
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
