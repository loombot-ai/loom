// THE RELAY CLIENT'S BUILD - the second of the two the design asked for.
//
// `docs/client-split.md` §14: the RELAY CLIENT is the LATEST RELEASE, its document and its assets both served
// from the relay, published as one release. This is what makes that possible without a second copy of the client: the SAME
// modules `client/panel.js` is made of, bundled with `./platform.js` pointing at the relay platform (`platform.relay.js`), and with
// the capabilities the remote home has.
//
// WHY THE SUBSTITUTION IS THE WHOLE MECHANISM AND NOT A DETAIL. The LOCAL CLIENT may not carry the relay's transport:
// measured 2026-10-14, `@noble` and the transport came to 62,297 bytes even with the branch cut by a define
// (`CLIENT-REUSE-PLAN.md` carries those numbers, from that file's comment). `alias` decides what `./platform.js` MEANS before a
// byte is emitted, so the file that reaches the relay is simply not in the LOCAL CLIENT's graph at all.
//
// Run it: `deno run -A tools/client_build.ts` - it reports what it built, documents and library both, and
// that is ALL it does: the files are WRITTEN by the app that serves them (`loom-hq`
// `apps/loom-relay/build.ts`, from a `remoteClient()` call), which is also where they are committed.
import * as esbuild from "esbuild";
import { clientBundle, hashOf, splitDocument, withoutComments } from "./page_build.ts";
import { KATEX_JS, KATEX_PATH } from "../loomd/web_katex_js.ts";
import { denoBundle } from "../relay/peer/build.ts";
import { dirname, fromFileUrl, join } from "@std/path";
import { PAGE } from "../shared/web_page_html.ts";
import { SETTINGS_VIEW } from "../shared/settings_view.ts";
import { ACCOUNT_SLOT, accountBlock } from "../shared/account_line.ts";

/**
 * THE ONE ENTRY, AND BOTH CLIENTS SHARE IT: the build, not the page, decides where it runs.
 *
 * RESOLVED FROM THIS FILE AND NOT FROM THE CALLER'S CWD (2026-10-17): a relative `client/panel.js` means
 * whatever the process happens to be standing in, and the second caller for this build stands somewhere
 * else (`loom-hq/apps/loom-relay`). esbuild takes an absolute path, so this is one.
 */
const ENTRY = join(dirname(fromFileUrl(import.meta.url)), "..", "client", "pages", "session.js");

/** The import map that declares this tree's dependencies, named from this file. */
const CONFIG = join(dirname(fromFileUrl(import.meta.url)), "..", "deno.json");

/** What the RELAY CLIENT cannot do, as BUILD-TIME constants so esbuild folds the branches out. */
const REMOTE_CAPS: Record<string, string> = {
  // NOTHING TO BIND AND NOTHING TO REVOKE: those are a machine's acts, and this page is not on that machine.
  LOOM_CAPS_ACCOUNT: "false",
  LOOM_CAPS_DEVICES: "false",
  LOOM_CAPS_PAIRING: "false",
  // THE DEV-ONLY CONTROL BELONGS TO A MACHINE WITH DEV ROUTES, and the RELAY CLIENT is not one.
  LOOM_DEV_ONLY: "false",
  // THE SETTINGS VIEW IS THIS CLIENT'S OWN, because this host serves no settings page (card
  // t20261019-055724-c662). `client/panel.js` gates the view on this name, so the LOCAL CLIENT folds the
  // whole thing out (`tools/page_build.ts` `defines` sets it false there) and this build carries it.
  LOOM_SETTINGS_VIEW: "true",
  // WHERE THE ACCOUNT SERVICE IS. A constant in `relay/peer/credential.ts` until 2026-10-18, and that
  // made a locally-built RELAY CLIENT ask PRODUCTION to exchange a ticket only the local account had signed -
  // "refused: the account could not be reached". A deployment leaves it unset; a local run points it at
  // its own account. Same shape as the relay's address, and the same reason.
  LOOM_ACCOUNT_ORIGIN: JSON.stringify(Deno.env.get("LOOM_ACCOUNT_ORIGIN") ?? "https://loombot.ai"),
};

/** `./platform.js` means this, in this build. */
/** `./platform.js` means this, in this build. */
/**
 * THE PLATFORM SEAM: WHICH IMPLEMENTATION OF THE ONE PAGE A BUILD GETS.
 *
 * `client/panel.js` is the whole client - every control, every row, the composer, the menus - and it is
 * ONE source for BOTH homes: `loomd` serves the LOCAL CLIENT to a browser at the machine, and the relay in `loom-hq`
 * builds the RELAY CLIENT into the document it serves to a person's phone. What differs between the two is six facts
 * about the world (`send`, `account`, `machineName`, `startRemote`, `doorUrl`, `capabilities`) and they
 * live in `client/platform.js` and `client/platform.relay.js`.
 *
 * SO THIS MAP IS THE SEAM, and it is the whole of it: a build says which of the two implementations it
 * wants, and esbuild's `onResolve` answers the import. Measured 2026-10-17, both directions: editing
 * `platform.js` alone changes the machine's page and leaves the RELAY CLIENT's bytes alone, and the reverse. A
 * A BUILD OF THE RELAY CLIENT THEREFORE NEEDS NO CHANGE IN `loom-hq` TO PICK UP A CHANGE HERE - which is what
 * makes one source for two homes worth having.
 *
 * `alias` WAS NOT AN OPTION: esbuild's `alias` matches PACKAGE names, not relative paths, so a relative
 * substitution has to be an `onResolve` plugin (`platformPlugin` below).
 */
const PLATFORM_SEAM: Record<string, string> = {
  "./platform.js": "./platform.relay.js",
};

/**
 * WHERE THE THREE CRYPTO SPECIFIERS COME FROM.
 *
 * NOT `node_modules`: `deno.json` declares them as JSR, and esbuild is a Node tool that reads no import map
 * - measured, `Could not resolve "@noble/ciphers/chacha.js"`. So Deno bundles `relay/peer/noble_entry.ts`
 * into the scratch directory and esbuild is handed that one file for all three names. The bytes are Deno's
 * own resolution of the same lock file the relay uses; there is no second implementation of the cipher.
 */
const NOBLE_ENTRY = join(
  dirname(fromFileUrl(import.meta.url)),
  "..",
  "relay",
  "peer",
  "noble_entry.ts",
);
const NOBLE_SPECIFIERS = [
  "@noble/ciphers/chacha.js",
  "@noble/hashes/hkdf.js",
  "@noble/hashes/sha2.js",
];

export interface RemoteClient {
  readonly scripts: Record<string, string>;
  readonly css: string;
  readonly documents: Record<string, string>;
  /**
   * WHAT THE DOCUMENT NAMES BESIDE ITSELF AND THE EDGE MUST SERVE, by name. The library is a FILE OF ITS
   * OWN here for the same reason it is on the machine -- and the argument, with the numbers, is at
   * `RemoteLib` below.
   */
  readonly libs: Record<string, RemoteLib>;
}

/**
 * A FILE THE DOCUMENT NAMES BESIDE ITSELF: the bytes, the URL, and the repo file they come from.
 *
 * THE LOCAL CLIENT HAS THE SAME THREE FACTS and builds the same file (`loomd/page_assets.ts` `LibAsset`,
 * `tools/page_build.ts` `renderAssets`): KaTeX is a file of its own, its URL is hashed from its own bytes,
 * and the session page's document names it AHEAD of the page's own script. The RELAY CLIENT differed in
 * exactly one way -- nobody built that file for it -- and that difference is the whole of "mathematics
 * does not render on the relay client" (card t20261019-055040-ef88, measured on the deployed client).
 *
 * WHY A FILE AND NOT THE DOCUMENT'S OWN BYTES, since that was the open question and it is a cost question.
 * Measured on the deployed relay client (2026-10-19, `the-relay-client-at-relay-loombot-ai`): the document
 * is served `cache-control: no-cache` with NO validator, and every session switch is a FULL DOCUMENT
 * NAVIGATION -- ~90 KB transferred and 262 KB decoded, ON EVERY SWITCH. Inlining the library would add its
 * bytes (273,144 raw; ~76 KB gzipped, ~65 KB brotli) to every one of those, for a file that never changes.
 * As a file of its own it is fetched ONCE, named by a hash of its own bytes, and read from the browser's
 * cache afterwards -- and the document's own bytes do not move at all. The local client reached the same
 * conclusion on 2026-10-14 for the same reason and this mirrors it rather than inventing a second answer.
 */
export interface RemoteLib {
  /** The path in the repo the bytes come from, which is what a failure names. */
  readonly source: string;
  /** The URL the document names: absolute from the relay's root, because `/s/<id>` is the same document. */
  readonly url: string;
  /** The path under the edge's asset directory the file is written to -- the URL, minus the prefix. */
  readonly asset: string;
  readonly text: string;
}

/**
 * THE DOCUMENT'S OWN DIRECTORY, AND THE FILES IT NAMES LIVE IN IT: an asset layer canonicalises
 * `assets/client/index.html` to `/client/`, so a file written beside that one is served beside it. The
 * edge names the same directory (`loom-hq` `apps/loom-relay/remote.ts` `CLIENT_PAGE_PATH`), and its asset
 * test asserts that the two agree rather than this comment claiming that they do.
 */
export const CLIENT_ASSET_PREFIX = "/client/";

/** One library, as the document and the edge each need it: a name hashed from its own bytes. */
async function remoteLib(name: string, source: string, text: string): Promise<RemoteLib> {
  const asset = name + "." + (await hashOf(text)) + ".js";
  return { source, url: CLIENT_ASSET_PREFIX + asset, asset, text };
}

/**
 * BUILD IT. Each page's document keeps its one style and its one script seam (`splitDocument`), exactly as
 * exactly as the LOCAL CLIENT does - the difference between the two builds is the platform, not the shape.
 */
export async function remoteClient(
  scratch?: string,
  // UNMINIFIED, FOR READING RATHER THAN SHIPPING: a bundle's own names are gone once esbuild minifies,
  // so every `grep` for a source identifier against a shipped asset answers 0 and reads like "not there".
  // Measured 2026-10-18 - three wrong diagnoses in one night came from exactly that.
  opts: { minify?: boolean } = {},
): Promise<RemoteClient> {
  const where = scratch ?? await Deno.makeTempDir({ prefix: "loom-edge-client-" });
  const noble = join(where, "noble.js");
  // `--config` IS EXPLICIT BECAUSE THE CALLER'S CWD IS NOT OURS (2026-10-17): `deno bundle` resolves the
  // import map from the working directory, so this failed the moment the build had a second caller standing
  // somewhere else (`loom-hq/apps/loom-relay`) - "Import @noble/ciphers/chacha.js not a dependency". The
  // config that declares those two packages is the one beside THIS file, so it is named from here.
  await denoBundle(
    ["bundle", "--quiet", "--no-check", "--config", CONFIG, NOBLE_ENTRY, "-o", noble],
    noble,
  );
  const nobleAlias: Record<string, string> = {};
  for (const spec of NOBLE_SPECIFIERS) nobleAlias[spec] = noble;
  const script = await clientBundle({
    entry: ENTRY,
    defines: REMOTE_CAPS,
    alias: PLATFORM_SEAM,
    packages: nobleAlias,
    minify: opts.minify,
  });
  if (/^[\t ]*(?:import|export)\b/m.test(script)) {
    throw new Error(ENTRY + ": the remote script carries an import or export statement");
  }
  // THE ACCOUNT LINE IS THE ONE HOLE A DOCUMENT HAS, AND THIS BUILD FILLS IT AS THE RELAY CLIENT (`ACCOUNT_SLOT`,
  // `shared/account_line.ts`). `onRelay: true` is the existing parameter for exactly this: the RELAY CLIENT that
  // came down the tunnel is not a machine sitting at loomd, so it is never shown Bind or Unbind - the
  // machine unbinds, a client closes the page (`accountBlock` argues it where the bytes are built).
  //
  // THE DESIGN'S 本地裁掉账户 UI, read precisely: the LOCAL CLIENT gates the DEVICE LIST out with
  // `LOOM_CAPS_DEVICES` (310 lines that are not in this build's bytes at all), and the account LINE is
  // mark-up rather than script - so the half that belongs to the document is decided here, once, by
  // passing the parameter that already existed.
  //
  // THE VIEW IS A VIEW AND NOT THE SLOT. `accountBlock(view)` returns the slot UNCHANGED when it is handed a
  // string - that is how a document keeps a hole for the server to fill - so replacing with `ACCOUNT_SLOT`
  // is an identity and leaves the hole in the RELAY CLIENT's document (measured: it did, the first attempt).
  //
  // WHAT IT SAYS IS XIAOHU'S CALL, MADE 2026-10-17: "the remote reader is already bound - show the bind
  // information." And it is TRUE rather than a choice of words: this document is only ever served to a
  // RELAY CLIENT, and nothing reaches the tunnel unless the machine is bound. So the line
  // is the BOUND one (`signedIn: true`) - `bound to loom · remote access is on` - and `onRelay` keeps the
  // Unbind form out of it, because the machine unbinds and a client closes the page.
  const edgeView = { signedIn: true, relayOn: true, account: "loom" } as const;
  const filled = PAGE.replace(ACCOUNT_SLOT, () => accountBlock(edgeView, true));
  // THE SCRIPT GOES BACK INTO THE DOCUMENT, WHICH IS THE ONE THING THIS BUILD DOES DIFFERENTLY - and it was
  // NOT happening (found 2026-10-17 by measuring the built file, not by reading this code): `splitDocument`
  // was called only to take the style, so the document shipped with its seam EMPTY and the 88,870-byte
  // script existed in memory and nowhere else. The addresses first answer was a blank page that fetched
  // nothing - which is what a reader calls "it does not work", and it is exactly the failure the third
  // client was retired for.
  //
  // WHY INLINE AND NOT A FILE: this document is the ONE address its own build serves, and a script of its
  // own would be a second file on a host whose asset layer held one (`relay/worker/remote.ts`'s history is
  // where that was measured, on the blank page at /client/). WHAT CHANGED ON 2026-10-19 IS ONE FILE: the
  // document still carries its OWN bundle inline -- that rule is this build's and it stands -- and what the
  // edge serves BESIDE it is now the library `remoteLib` below builds, at a path with an arm of its own
  // (`loom-hq` `apps/loom-relay/index.ts`, `CLIENT_LIB_PATH`). A document that named a script of its own and
  // a host that served nothing else was the whole of "mathematics does not render on the relay client".
  // ONE DOCUMENT, AND IT IS THE ONLY PAGE THIS BUILD MAKES (card t20261019-055724-c662).
  //
  // IT BUILT THREE AND THE EDGE SERVED ONE. `session`, `home: homePage("/w")` and `settings:
  // settingsPage()` were all rendered here, and `loom-hq` `apps/loom-relay/build.ts` writes exactly one of
  // them - `documents.session` - to `assets/client/index.html`, because this host's asset layer holds ONE
  // document plus the libraries that document names (its own test refuses a second `.html` beside it, and
  // the edge routes `/client/`, `/s/<id>` and `/` to that one file). So the other two were pages NOBODY
  // SERVED: a settings page built for an origin whose `/settings` is the URL rule's 404 ("this relay routes
  // by device id and this URL names none"), and a picker page no address on this edge ever answered with.
  //
  // WHAT REPLACED THE ONE THAT MATTERED IS THIS DOCUMENT'S OWN SETTINGS VIEW. Xiaohu, 2026-10-19: 那个 model
  // 控件打开客户端自己的设置视图,由这些端点喂 - the model control opens THE CLIENT'S OWN SETTINGS VIEW,
  // fed by the endpoints the client already has. So the view is inserted below (`shared/settings_view.ts`
  // SETTINGS_VIEW), shut, and `client/panel.js` opens it on this build when the fragment is `#settings`.
  // Nothing was given up with the deleted documents: the LOCAL CLIENT still builds all three pages from the
  // same sources (`tools/page_build.ts` `documents`), and the model section they carried is the SAME markup
  // the view carries - one definition, in `shared/settings_view.ts`.
  const parts = splitDocument(filled);
  // THE SETTINGS VIEW, CARRIED BY THE ONE DOCUMENT AND SHUT. It goes after the panel and the scrim so
  // document order paints it over both (this page sets no z-index anywhere - `tests/web_test.ts` pins the
  // zero), and before the script, which is where the client finds it. THE MARKUP IS COMMENT-STRIPPED, for
  // the reason the local build's pages are (`withoutComments`): those comments are for a reader of the
  // source, and this document is what a session switch fetches again.
  const view = withoutComments(SETTINGS_VIEW);
  // THE SCRIPT GOES BACK INTO THE DOCUMENT, WHICH IS THE ONE THING THIS BUILD DOES DIFFERENTLY - and it was
  // NOT happening (found 2026-10-17 by measuring the built file, not by reading this code): `splitDocument`
  // was called only to take the style, so the document shipped with its seam EMPTY and the 88,870-byte
  // script existed in memory and nowhere else. The address's first answer was a blank page that fetched
  // nothing - which is what a reader calls "it does not work", and it is exactly the failure the third
  // client was retired for.
  //
  // WHY INLINE AND NOT A FILE: this document is the ONE address its own build serves, and a script of its
  // own would be a second file on a host whose asset layer held one (`relay/worker/remote.ts`'s history is
  // where that was measured, on the blank page at /client/). WHAT CHANGED ON 2026-10-19 IS ONE FILE: the
  // document still carries its OWN bundle inline -- that rule is this build's and it stands -- and what the
  // edge serves BESIDE it is now the library `remoteLib` below builds, at a path with an arm of its own
  // (`loom-hq` `apps/loom-relay/index.ts`, `CLIENT_LIB_PATH`). A document that named a script of its own and
  // a host that served nothing else was the whole of "mathematics does not render on the relay client".
  //
  // THE LIBRARIES AHEAD OF THE PAGE'S OWN SCRIPT -- the same order and the same reason as the local
  // client's (`loomd/page_assets.ts` `BEFORE`): the page's script is a MODULE, which the browser runs only
  // after the document is parsed, so a classic script with a src written FIRST in the document has always
  // run first, and the name is declared by the time `client/katex.js` reads it. NOT AN IMPORT: an import is
  // a request on the boot path, where one failed fetch leaves a page that looks perfect and does nothing --
  // the failure inlining the parser exists to remove. NO `onerror` EITHER: a library that does not arrive is
  // not a page that does nothing, it is a page that draws the LaTeX source (`client/markdown.js`), so a red
  // banner over it would be a lie. (`loomd/page_assets.ts` makes the same call in the same words.)
  //
  // WRITTEN IN AFTER `splitDocument` HAS ALREADY SEEN THE DOCUMENT, and that is not tidiness: that function
  // refuses a document with a second `<script>`, and this tag IS a second one -- the one script in either
  // build that is a FILE rather than the page's own bundle.
  const libs = { katex: await remoteLib("katex", KATEX_PATH, KATEX_JS) };
  const before = '<script src="' + libs.katex.url + '"></script>';
  const session = parts.head + "<style>" + parts.style + "</style>" + parts.between + view + "\n" +
    before + parts.open + script + "</script>" + parts.tail;
  // THE ONE RULE THIS DOCUMENT MUST KEEP, checked here rather than assumed: the bundle IS in the file. The
  // old loop asserted this per kind; with one document it is this assertion, and the other half of that
  // loop - that a document carries no script of its OWN - is `splitDocument`'s own refusal above.
  if (session.indexOf(script) < 0 || parts.script.trim() !== "") {
    throw new Error(
      "the RELAY CLIENT's document does not carry its bundle inline - this host's asset layer serves one " +
        "file, so a script of its own would 404 on itself",
    );
  }
  const documents: Record<string, string> = { session };
  esbuild.stop();
  return { scripts: { app: script }, css: parts.style, documents, libs };
}

if (import.meta.main) {
  const built = await remoteClient();
  console.log(
    "relay client: script " + built.scripts.app.length + " bytes, css " + built.css.length +
      " bytes, documents " + Object.keys(built.documents).join("/") +
      ", libs " + Object.entries(built.libs).map(([name, lib]) =>
        name + " " + lib.text.length + " bytes at " + lib.url
      ).join(" "),
  );
}
