// THE PHONE'S PAGE: one document, nothing to fetch, and the client inlined into it.
//
// A PAGE THAT FETCHES ITS OWN SCRIPT IS A PAGE THAT CAN ARRIVE BROKEN. That is not a preference, it is the
// incident this repository already paid for once (tracking:page-dies-silently-when-a-request-fails): a
// restored iOS tab fetched the module and the module never came, so the markup looked perfect and the page
// said nothing. The phone is the device where that happens most, so the phone's page is ONE file with the
// whole client inside it, and the only thing it fetches is loomd's own page - over the tunnel it just made.
//
// HOW THE SCRIPT GETS IN, and why it is a built file rather than an import. The client is TypeScript with
// real imports (`protocol.ts` and the state machines are SHARED with loomd, not copied), and a browser cannot
// parse a type annotation - so `relay/peer/build.ts` bundles it into `peer/page.js` with `deno bundle`,
// which is a step a PERSON runs and which `tests/relay_peer_page_test.ts` re-runs and byte-compares so a
// stale bundle can never ship. This module reads that file at import time, the way
// `client/markdown.js` imports the markdown parser, so the bytes served are the bytes on disk.
//
// WHAT IS NOT INLINED HERE ANY MORE: the service worker (`peer/sw.ts`, served as `/__loom/sw.js`). It was
// the piece that answered the URLs this document names -- scripts, modules, styles and frames, all fetched by
// the browser from the relay's origin -- out of the tunnel the page held. IT WENT WITH THE REMOTE CLIENT
// (2026-10-17: `relay_migration_test.ts` is that retirement as assertions), and what is left is the shell
// itself, which nothing serves any more (`wrangler.toml` says so where the assets are declared).
import { BUNDLE_MARKER, BUNDLE_PATH } from "./peer/build.ts";
import { ACCOUNT_ORIGIN } from "./peer/credential.ts";
import { rootUrl } from "../loom/root.ts";

/** The shell's bytes, with one hole where the client's bundle goes. */
const SHELL = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>loom</title>
<style>
:root { color-scheme: dark; --bg: #101014; --fg: #e8e8ec; --dim: #9a9aa6; --bad: #ff9d7a; --line: #2a2a33; }
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; }
body { background: var(--bg); color: var(--fg); font: 16px/1.5 -apple-system, system-ui, sans-serif;
  padding: max(16px, env(safe-area-inset-top)) 16px calc(16px + env(safe-area-inset-bottom)); }
main { max-width: 40rem; margin: 0 auto; }
h1 { font-size: 1.25rem; font-weight: 600; margin: 0 0 0.5rem; }
p { margin: 0.5rem 0; }
#loom-status { color: var(--dim); }
#loom-status.bad { color: var(--bad); }
#loom-limits { color: var(--bad); }
/* THE ONE BLOCK THAT POINTS SOMEWHERE, and it holds a LINK rather than a field: a phone with no
   credential is sent to its account, and the only thing that happens on this page is the tap. */
#loom-unpaired { margin-top: 1rem; border-top: 1px solid var(--line); padding-top: 1rem; color: var(--dim); }
#loom-unpaired a { color: var(--fg); }
#loom-banner { position: fixed; left: 0; right: 0; bottom: 0; z-index: 1; padding: 10px 16px calc(10px + env(safe-area-inset-bottom));
  background: #2a1d18; color: var(--bad); font-size: 0.9rem; border-top: 1px solid #4a2f24; }
/* THE PAGE, IN A FRAME AS TALL AS THE WINDOW - and it SCROLLS ITSELF, which is the point: inside a frame the
   page's own scrollY, innerHeight and scrollTo mean what they mean when loomd serves it directly, so the
   reader's place is read and written in the document the reader is actually in. A frame as tall as its
   CONTENT instead (the structure before this one) makes the SHELL's window the one that scrolls, and the
   page's own readings are then readings of a document with nothing to scroll. See client/panel.js,
   readerParent, which tells the two apart. */
#loom-frame { position: fixed; inset: 0; width: 100%; height: 100%; border: 0; background: var(--bg); }
</style>
</head>
<body>
<main>
<h1>loom</h1>
<p id="loom-status" role="status" aria-live="polite">Starting…</p>
<p id="loom-limits"></p>
<p id="loom-unpaired" hidden>There is no credential for this loomd on this phone yet, and there is
nothing to paste: the authorization is done in your account, at
<a href="${ACCOUNT_ORIGIN}/account">${ACCOUNT_ORIGIN}/account</a> - open it there and choose this
machine.</p>
</main>
<div id="loom-banner" hidden></div>
<script type="module">
/*LOOM_PAGE_BUNDLE*/
</script>
</body>
</html>
`;

/** Where the bundle is, read from disk ONCE and kept as the bytes the page will serve. */
export const PAGE_BUNDLE: string = readBundle();

function readBundle(): string {
  const text = Deno.readTextFileSync(rootUrl(BUNDLE_PATH));
  if (!text.includes(BUNDLE_MARKER)) {
    throw new Error(
      "relay/peer/page.js is missing its marker, so it is not a bundle this build made: run " +
        "`deno run -A relay/peer/build.ts`",
    );
  }
  if (text.includes("</" + "script")) {
    throw new Error("the bundle contains a script tag, which cannot be inlined into a page");
  }
  return text;
}

/** THE PAGE. One document; the only request it makes is loomd's, over the tunnel. */
export function phonePage(): string {
  // A function as the replacement: a bundle full of `$&` must not be read as a replacement pattern.
  return SHELL.replace("/*LOOM_PAGE_BUNDLE*/", () => PAGE_BUNDLE);
}
