// WHERE THE ACCOUNT SERVICE IS, AS THE PAGE'S OWN DOCUMENT SAYS IT.
//
// TWO FACES HERE, AND THE THIRD IS THE DEPLOYMENT'S. `tools/client_build.ts` WRITES the line into the
// document it builds and the page READS it at boot (`documentAccountOrigin`); the deployment that stands
// beside a different account REWRITES that line on the way out, and that rewrite is the EDGE's own
// (`loom-hq` `apps/loom-relay/remote.ts` `withAccountOrigin`, called from its `index.ts` `clientPage`) -
// not a function in this file. A copy lived here until 2026-10-19 (card t20261019-051604-1780) with no
// caller in this tree, and the edge is deliberately the one file in its app that reads nothing out of
// `loom`. What holds the two ends of the NAME together is the pair of tests that build the document from
// this tree and grep the committed file for the line - not a module both sides import.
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
// `loom-hq/apps/loom-relay/tests/relay_assets_test.ts` (the committed files): grep the hashed files for the origin
// and there is nothing to find.
//
// THE VALUE IS `https://loombot.ai` AND NOTHING HERE SAYS SO. The default is the BUILD's
// (`tools/client_build.ts`, from the environment, falling back to the address `loombot/account.ts` declares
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
 * `JSON.stringify` AND NOT A BARE INTERPOLATION: what goes in is a JSON string literal, which is what the
 * serving deployment's rewrite looks for and replaces (`loom-hq` `apps/loom-relay/remote.ts`). An origin is
 * never prose in a document, and a deployment's own text can never become script - the quotes are the
 * boundary, and the rewrite refuses a value that is not one.
 */
export function accountOriginLine(origin: string): string {
  return "<script>globalThis." + ACCOUNT_ORIGIN_GLOBAL + "=" +
    JSON.stringify(origin) + "</script>";
}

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
