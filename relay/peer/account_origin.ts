// WHERE THE ACCOUNT SERVICE IS, AS THE PAGE'S OWN DOCUMENT SAYS IT.
//
// ONE FACT, THREE FACES, ONE MODULE. `tools/client_build.ts` WRITES the line into the document it builds,
// the page READS it at boot (`documentAccountOrigin`), and a deployment that stands beside a different
// account REWRITES it on the way out (`withAccountOrigin`). They live together so that the global's name,
// the shape of the line and the rewrite cannot drift apart - which the previous shape got from an import
// and this one gets from being the same file.
//
// WHY IT IS NOT A CONSTANT IN THE BUNDLE ANY MORE (2026-10-19, card t20261019-050119-d344). It used to be
// `relay/peer/credential.ts`'s `ACCOUNT_ORIGIN`, compiled into the document's script as a string literal
// (`var ACCOUNT_ORIGIN="https://loombot.ai"`, twice: once from this build's own define and once from that
// module) and then rewritten at serve time by replacing that literal in the document's bytes - which only
// works while the script is INSIDE the document. The document's script and sheet are now content-hashed
// FILES with a year-long immutable cache (`tools/client_build.ts`, `loom-hq` `apps/loom-relay`
// `assets/_headers`), so a byte of a hashed file that depends on the deployment is a byte that cannot be
// cached at all: the account's address is now a HOLE IN THE DOCUMENT, and not one of the hashed files
// contains it. That is the assertion, in `tests/client_build_test.ts` (the bundle) and in
// `apps/loom-relay/tests/relay_assets_test.ts` (the committed files): grep the hashed files for the origin
// and there is nothing to find.
//
// THE VALUE IS `https://loombot.ai` AND NOTHING HERE SAYS SO. The default is the BUILD's
// (`tools/client_build.ts`, from the environment, falling back to the address `loomd/account.ts` declares
// as this machine's default account) - it is the document on disk that holds it, and it is the document
// that answers "which account does this page talk to?" on the wire.
//
// IT IS A CLASSIC SCRIPT AND NOT A `meta` TAG, and that is the ordering argument rather than a taste: the
// document's own script is a MODULE, which the browser runs only after the document is parsed, and this
// line is written ahead of it - the same place, and the same reason, as the maths library the document
// names beside itself (`client_build.ts`). A `meta` element would push the read into the module, where a
// missing value means a page that boots and then fails somewhere else.
//
// WHY A GLOBAL AND NOT A FETCH OF SOMETHING. The account is ANOTHER ORIGIN, and the page cannot derive it:
// it is served from the relay, and `location.origin` is the relay's. So the value has to travel in the
// document, and the document is the only thing the deployment serves itself.

/** The name the document declares the account's origin under. Read by the page, written by the build. */
export const ACCOUNT_ORIGIN_GLOBAL = "LOOM_ACCOUNT_ORIGIN";

/**
 * THE ONE LINE A DOCUMENT NEEDS, as bytes: a classic script assigning the global.
 *
 * `JSON.stringify` AND NOT A BARE INTERPOLATION: what goes in is a JSON string literal, which is what
 * `withAccountOrigin` below looks for and replaces. An origin is never prose in a document, and a
 * deployment's own text can never become script - the quotes are the boundary, and the reader refuses
 * anything that is not a string.
 */
export function accountOriginLine(origin: string): string {
  return "<script>globalThis." + ACCOUNT_ORIGIN_GLOBAL + "=" +
    JSON.stringify(origin) + "</script>";
}

/**
 * THE VALUE INSIDE THAT LINE, as the JSON string literal that follows the assignment. Anchored on the
 * assignment and NOT on the origin: the rewrite has to find this line in a document it did not build,
 * whose origin it does not know - and the line is what this module writes.
 *
 * A document could in principle carry the text `globalThis.LOOM_ACCOUNT_ORIGIN="..."` somewhere else - in
 * a comment, in a sentence about the line itself - and this reader would rewrite THAT. It is refused
 * rather than argued: `withAccountOrigin` refuses a document that carries the assignment more than once,
 * because then what it is looking at is not a slot.
 */
const SLOT = /globalThis\.LOOM_ACCOUNT_ORIGIN=("(?:[^"\\]|\\.)*")/g;

/**
 * WHERE THIS PAGE'S ACCOUNT IS, read from the document's own line - the one global the page needs that no
 * parameter can carry.
 *
 * IT THROWS WHEN NOTHING NAMED ONE, and that is the only honest answer: a page that invented a default
 * would send a ticket to an account that did not mint it, which is exactly the failure the substitution
 * exists to prevent (MEASURED 2026-10-18: a locally built client asked PRODUCTION to exchange a ticket
 * only the local account had signed, and the page sat at "the account could not be reached").
 */
export function documentAccountOrigin(): string {
  const at: unknown = (globalThis as unknown as Record<string, unknown>)[ACCOUNT_ORIGIN_GLOBAL];
  if (typeof at !== "string" || at === "") {
    throw new Error(
      "this page's document does not name its account service: globalThis." +
        ACCOUNT_ORIGIN_GLOBAL +
        " is not a string. The line is written by `tools/client_build.ts` (`accountOriginLine`) and a " +
        "deployment may rewrite it, but nothing may leave it out.",
    );
  }
  return at;
}

/**
 * THE DOCUMENT WITH ITS ACCOUNT POINTED AT `configured` - or the document itself when there is nothing to
 * point it at.
 *
 * AN ORIGIN IS A DEPLOYMENT'S FACT AND THE DOCUMENT IS THE ONLY PART OF THE PAGE A DEPLOYMENT SERVES, so
 * this is the whole of what the relay's Worker does to the bytes on the way out. NO VARIABLE MEANS NO EDIT
 * AT ALL: the bytes come back untouched, which is what keeps the committed artifact and the document on
 * the wire the same file for the deployment that IS production.
 *
 * THE SAME ORIGIN IS ALSO NO EDIT: a deployment whose account is the one the document was built for is
 * already holding the right bytes, and returning them unchanged keeps "the file on disk is what a browser
 * gets" true for production in the strongest form - the string is never even rebuilt.
 *
 * A DOCUMENT WITH NO SLOT IS A REFUSAL AND NOT A NO-OP. This is called only by a deployment that HAS said
 * which account it stands beside; handing back a document that names another one would send this page's
 * tickets to an account the person is not using, and `index.ts` `clientPage` turns the throw into a 503
 * that says so.
 */
export function withAccountOrigin(html: string, configured?: string): string {
  const origin = (configured ?? "").trim().replace(/\/+$/, "");
  if (origin === "") return html;
  const slots = [...html.matchAll(SLOT)];
  if (slots.length === 0) {
    throw new Error(
      "this document carries no account-origin slot: no `globalThis." + ACCOUNT_ORIGIN_GLOBAL +
        '="..."` line, so it cannot be pointed at another account',
    );
  }
  if (slots.length > 1) {
    throw new Error(
      "this document carries the account-origin line " + slots.length +
        " times, so there is no one slot to fill",
    );
  }
  const found = slots[0];
  if (found[1] === JSON.stringify(origin)) return html;
  const at = found.index ?? 0;
  return html.slice(0, at + found[0].length - found[1].length) + JSON.stringify(origin) +
    html.slice(at + found[0].length);
}
