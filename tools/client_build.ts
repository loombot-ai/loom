// THE RELAY CLIENT'S BUILD - the second of the two the design asked for.
//
// `docs/client-split.md` §14: the RELAY CLIENT is the LATEST RELEASE, its document and its assets both served
// from the relay, published as one release. This is what makes that possible without a second copy of the client: the SAME
// modules `client/panel.js` is made of, bundled with `./platform.js` pointing at the relay platform (`platform.relay.js`), and with
// the capabilities the remote home has.
//
// WHY THE SUBSTITUTION IS THE WHOLE MECHANISM AND NOT A DETAIL. The LOCAL CLIENT may not carry the relay's transport:
// measured 2026-10-14, `@noble` and the transport came to 62,297 bytes even with the branch cut by a define
// (`docs/client-reuse-plan.md` carries those numbers, from that file's comment). `alias` decides what `./platform.js` MEANS before a
// byte is emitted, so the file that reaches the relay is simply not in the LOCAL CLIENT's graph at all.
//
// Run it: `deno run -A tools/client_build.ts` - it reports what it built, documents and library both, and
// that is ALL it does: the files are WRITTEN by the app that serves them (`loom-hq`
// `apps/loom-relay/build.ts`, from a `remoteClient()` call), which is also where they are committed.
import * as esbuild from "esbuild";
import { clientBundle, minifyStyle, splitDocument, withoutComments } from "./page_build.ts";
import { KATEX_JS, KATEX_PATH } from "../loombot/web_katex_js.ts";
import { SHEET_TEXT } from "../shared/sheet_text.ts";
import { denoBundle } from "../relay/peer/build.ts";
import { dirname, fromFileUrl, join } from "@std/path";
import { PAGE } from "../shared/web_page_html.ts";
import {
  CONSENT_ACCOUNT_SLOT,
  SETTINGS_PAGE,
  SETTINGS_PAGE_SLOT,
} from "../shared/settings_view.ts";
import { ACCOUNT_SLOT, accountBlock } from "../shared/account_line.ts";
// THE DOCUMENT'S ACCOUNT SLOT AND THE DEPLOYMENT THAT FILLS IT (`relay/peer/account_origin.ts`).
import { accountOriginLine } from "../relay/peer/account_origin.ts";
import { SEAM } from "../relay/seam.generated.ts";
// THE ADDRESS THIS DOCUMENT IS BUILT FOR, READ FROM THE MODULE THAT DECLARES IT (`loombot/account.ts`), so
// the build and a machine on this host cannot disagree about which account is production's.
import { DEFAULT_ACCOUNT_ORIGIN } from "../loombot/account.ts";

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
  // NOTHING TO REVOKE: that is a machine's act, and this page is not on that machine. ONE FLAG, because
  // this is the only capability a page still gates code on (`client/AGENT.md`).
  LOOM_CAPS_DEVICES: "false",
  // THE DEV-ONLY CONTROL BELONGS TO A MACHINE WITH DEV ROUTES, and the RELAY CLIENT is not one.
  LOOM_DEV_ONLY: "false",
  // AND WHERE THE ACCOUNT SERVICE IS IS NOT A DEFINE ANY MORE (2026-10-19, card t20261019-050119-d344).
  // It was one - `LOOM_ACCOUNT_ORIGIN`, a string literal the bundle carried and a deployment rewrote -
  // and that only works while the bundle is INSIDE the document. The bundle is a content-hashed file
  // with a year-long immutable cache now, so the address is the DOCUMENT's line
  // (`BUILT_ACCOUNT_ORIGIN` below, written by `accountOriginLine`) and not one byte of the hashed files
  // depends on which account this deployment stands beside. A test greps for it.
};

/**
 * WHICH ACCOUNT THIS DOCUMENT IS BUILT FOR - the value its slot carries on disk, which is what every
 * deployment starts from and what PRODUCTION keeps (the edge edits nothing when its own variable says
 * nothing).
 *
 * THE ENVIRONMENT WINS, for the same reason and in the same shape as the relay's address: a build that
 * is not production's needs a document that names the account it will actually talk to, and `loombot` reads
 * `ACCOUNT_ORIGIN` for the same decision. One value, two spellings, and the second one is here because a
 * BUILD is not a process at the machine (the variable is read once, by whoever runs the build).
 *
 * THE DEFAULT IS READ FROM `loombot/account.ts` RATHER THAN RETYPED: that module declares it as where this
 * machine signs in unless the environment names another service, and a second copy of the address here is
 * how a build and a daemon would come to disagree about which account production IS.
 */
const BUILT_ACCOUNT_ORIGIN = (Deno.env.get("LOOM_ACCOUNT_ORIGIN") ?? DEFAULT_ACCOUNT_ORIGIN)
  .trim().replace(/\/+$/, "");

/** `./platform.js` means this, in this build. */
/** `./platform.js` means this, in this build. */
/**
 * THE PLATFORM SEAM: WHICH IMPLEMENTATION OF THE ONE PAGE A BUILD GETS.
 *
 * `client/panel.js` is the whole client - every control, every row, the composer, the menus - and it is
 * ONE source for BOTH homes: `loombot` serves the LOCAL CLIENT to a browser at the machine, and the relay in `loom-hq`
 * builds the RELAY CLIENT into the document it serves to a person's phone. What differs between the two is four facts
 * about the world (`send`, `account`, `startRemote`, `doorUrl`) and they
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
  /** The page's own bundle, as it is written to disk and served. The document NAMES it (`files`). */
  readonly scripts: Record<string, string>;
  /** The page's one stylesheet, minified: `files.style.text`, named from here as well as by the document. */
  readonly css: string;
  readonly documents: Record<string, string>;
  /**
   * WHAT THE DOCUMENT NAMES BESIDE ITSELF AND THE EDGE MUST SERVE, by name. The library is a FILE OF ITS
   * OWN here for the same reason it is on the machine -- and the argument, with the numbers, is at
   * `RemoteLib` below.
   */
  readonly libs: Record<string, RemoteLib>;
  /**
   * THE PAGE'S OWN SCRIPT AND SHEET, AS FILES BESIDE THE DOCUMENT -- which is the whole of what this
   * build changed on 2026-10-19 (card t20261019-050119-d344).
   *
   * WHY THEY ARE NOT IN THE DOCUMENT, and it is the same cost argument the library won, with the size the
   * other way round: the document is served `no-cache` and re-fetched on EVERY navigation, while its two
   * files together are 250 KB of the 267,700 the document used to be. Named by a hash of their own bytes
   * and served `immutable`, they are fetched once and read from the browser's cache afterwards; what a
   * navigation then fetches is the MARKUP (14 KB, and ~5 KB on the wire) and nothing else.
   *
   * IT IS ALSO WHAT MAKES THE DOCUMENT'S OWN CACHE HEADERS A DECISION RATHER THAN A HOPE: a document that
   * carries its bundle cannot be given a lifetime at all (the bundle moves with every release), and a
   * document that NAMES one can be revalidated in a few hundred bytes (`loom-hq` `apps/loom-relay`
   * `index.ts` `clientPage`).
   */
  readonly files: {
    readonly script: RemoteFile;
    readonly style: { readonly product: RemoteFile; readonly panel: RemoteFile };
  };
}

/**
 * A FILE THE DOCUMENT NAMES BESIDE ITSELF: the bytes, the URL, and the name both are made of.
 *
 * ONE SHAPE FOR THREE FILES, and it is the shape the whole arrangement rests on: `<name>.<hash>.js`,
 * where the hash is the first 8 bytes of SHA-256 of the file's own bytes (`page_build.ts` `hashOf`, the
 * family's one asset hash). A file whose name carries its own hash cannot change under its URL, which is
 * what makes `cache-control: immutable` honest rather than a promise about tomorrow's deploy.
 */
export interface RemoteFile {
  /** The URL the document names: absolute from the relay's root, because `/session/<id>` is the same document. */
  readonly url: string;
  /** The path under the edge's asset directory the file is written to -- the URL, minus the prefix. */
  readonly asset: string;
  readonly text: string;
}

/**
 * A LIBRARY THE DOCUMENT NAMES, which is a `RemoteFile` that also knows which repo file it came from.
 *
 * THE LOCAL CLIENT HAS THE SAME FACTS and builds the same file (`loombot/page_assets.ts` `LibAsset`,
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
 * AND THE PAGE'S OWN SCRIPT AND SHEET FOLLOWED IT ON 2026-10-19, for the same reason and with the same
 * shape: one rule, three files.
 */
export interface RemoteLib extends RemoteFile {
  /** The path in the repo the bytes come from, which is what a failure names. */
  readonly source: string;
}

/**
 * THE DOCUMENT'S OWN DIRECTORY, AND THE FILES IT NAMES LIVE IN IT: an asset layer canonicalises
 * `assets/client/index.html` to `/client/`, so a file written beside that one is served beside it. The
 * edge names the same directory (`loom-hq` `apps/loom-relay/remote.ts` `CLIENT_PAGE_PATH`), and its asset
 * test asserts that the two agree rather than this comment claiming that they do.
 */
/** The two link elements an added-to-Home-Screen app needs on the origin that owns push. */
const MANIFEST_LINK = '<link rel="manifest" href="' + SEAM.MANIFEST_PATH + '">' +
  '<link rel="apple-touch-icon" href="/icons/loom-180.png">';

export const CLIENT_ASSET_PREFIX = SEAM.CLIENT_PAGE_PATH;

/**
 * **THE PREFIX A SHARED SHEET IS NAMED BY** (owner, 2026-12-18). A sheet the daemon also serves must have ONE
 * address on this host, and `/assets/` is the daemon's own (`loombot/page_assets.ts` `ASSET_PREFIX`) and the
 * directory `e85bbcb` reserved for build outputs - readable without a session, and nothing but build output.
 * The relay's own files (`session.js`, `katex.js`) keep `CLIENT_ASSET_PREFIX`: no other page on this host names
 * them, so a second address for them would be a second name for nothing.
 */
export const SHARED_ASSET_PREFIX = "/assets/";

/** One file, as the document and the edge each need it: a stable name, and its bytes. */
function remoteFile(
  name: string,
  ext: string,
  text: string,
  prefix: string = CLIENT_ASSET_PREFIX,
): RemoteFile {
  const asset = name + "." + ext;
  return { url: prefix + asset, asset, text };
}

/** One library: a `RemoteFile` that also remembers where its bytes came from. */
async function remoteLib(
  name: string,
  source: string,
  text: string,
  prefix: string = CLIENT_ASSET_PREFIX,
): Promise<RemoteLib> {
  return { source, ...(await remoteFile(name, "js", text, prefix)) };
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
  // THE ACCOUNT IS A PARAMETER AND NOT ONLY AN ENVIRONMENT VARIABLE (2026-10-21, card t20261021-061458-4c40):
  // `BUILT_ACCOUNT_ORIGIN` above is read ONCE, when this module loads, which is right for a build run
  // from a shell and wrong for a caller that knows a different account than the environment names -
  // `loom-hq`'s relay build is that caller. One artifact served by two deployments was the thing that
  // produced the serve-time rewrite and the hole it filled; this is how a deployment builds ITS bytes.
  opts: { minify?: boolean; accountOrigin?: string } = {},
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
  // came down the tunnel is not a machine sitting at loombot, so it is never shown Bind or Unbind - the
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
  // **AND SINCE 2026-11-26 A PHONE GETS A ROW OF ITS OWN** (`shared/account_line.ts` phoneRow): the account's address
  // and the way BACK to it - `/`, the servers page on THIS DOCUMENT'S OWN ORIGIN (2026-11-27: `relay.loombot.ai/`
  // answers `<title>Your servers - loom</title>`, so the door and the page are one origin and no cookie has to cross
  // one), which is why a phone can no longer be trapped in one machine's panel. `onRelay: true` is what asks for it.
  // IT LEADS WITH THE PHONE AND RESERVES NO CELL (2026-12-02: every boxed row of the drawer leads with a mark, and
  // this one's is the same drawing the machine's row carries), and the
  // address is NOT a hole in this document: neither this build nor the edge behind it knows an email - ONE
  // DOCUMENT SERVES EVERY MACHINE - so the cell says `account` here and the phone asks the account service itself,
  // with the cookie it already holds (`client/panel.js`, the row's own block). THE MACHINE'S OWN DOCUMENT IS THE
  // OTHER CASE AND IT DOES KNOW ONE (2026-11-27): the credential carries the address, so `loombot/page_assets.ts`
  // renders it into this same row at first paint, and the page then asks nobody. Nothing here changes for that -
  // an empty address emits exactly the markup below, which is why this build's bytes do not move when the field
  // arrives.
  //
  // THE MACHINE'S NAME IS THE ONE THING THIS BUILD CANNOT WRITE (2026-10-29): one document serves every
  // machine, so the row's host is an empty span here and `client/panel.js` fills it from `/apis/server`
  // through the tunnel - `shortHost` is the same function the server draws with, imported by that page, so
  // the two homes cannot spell a machine's name differently. THE DOOR IS BUILT IN, at the one origin this
  // deployment stands beside: `BUILT_ACCOUNT_ORIGIN`, the same value the document's own account line names.
  // **THE ONE ORIGIN THIS DOCUMENT IS BUILT FOR, NAMED ONCE** (2026-11-27). `opts.accountOrigin` is the caller's -
  // `loom-hq`'s relay build and a rig both pass their own - and the environment is the shell's fallback; whichever
  // wins has to be the value ALL READERS agree on, because they are facts about ONE deployment: the document's own
  // `LOOM_ACCOUNT_ORIGIN` line, and the settings page's traces link. (The phone's row was a third reader until
  // 2026-11-27 and is not one any more: it goes to `/`, its own origin, so there is nothing for a build to tell it.)
  // ONE OF THE TWO read the module constant until 2026-11-27 while the other read the caller's, so a build made for
  // another account named its own service in the line and drew a row at PRODUCTION beside it - measured by this
  // tree's own drawer rig, whose document was built for a stub and still pointed at loombot.ai.
  const accountAt = opts.accountOrigin ?? BUILT_ACCOUNT_ORIGIN;
  const edgeView = { signedIn: true, relayOn: true, account: "loom" } as const;
  const filled = PAGE.replace(
    ACCOUNT_SLOT,
    () =>
      // NOTHING IS EMPTIED HERE ANY MORE (2026-11-27): the address used to be a slot this build blanked so the edge
      // could fill it, and the edge CANNOT - it holds no session - so the hole always shipped empty and the row was a
      // dot in an empty box (the owner's own screenshot). The row now carries the word `account` and asks the account
      // service at run time, so what this build writes is the row itself.
      accountBlock(edgeView, true),
  );
  // ONE DOCUMENT, AND IT IS THE ONLY PAGE THIS BUILD MAKES (card t20261019-055724-c662).
  //
  // IT BUILT THREE AND THE EDGE SERVED ONE. `session`, `home: homePage("/w")` and `settings:
  // settingsPage()` were all rendered here, and `loom-hq` `apps/loom-relay/build.ts` writes exactly one of
  // them - `documents.session` - to `assets/client/index.html`, because this host's asset layer holds ONE
  // document plus the files that document names (its own test refuses a second `.html` beside it, and the
  // edge routes `/client/`, `/session/<id>` and `/` to that one file). So the other two were pages NOBODY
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
  // **THE SETTINGS PAGE IS IN THIS DOCUMENT, ON THIS HOME TOO** (2026-11-24; a full-screen view of its own since
  // 2026-11-25). It used to be a sheet inserted at the end of the document's body - `SETTINGS_VIEW`, shut, opened by
  // the `#settings` fragment - and it is one page with labelled blocks now (`shared/settings_view.ts`, reached
  // through `SETTINGS_PAGE_SLOT`, which `shared/web_page_html.ts` places at the top level of the body). Nothing is
  // appended here: this build fills the slot in `parts.between`, exactly as the machine's build does
  // (`tools/page_build.ts`), so the two homes cannot draw the page two ways.
  //
  // THE EDGE'S COPY CARRIES NO DEVICES, NO TRACES SWITCH AND NO DAEMON PAIR: revoking a device is the machine's act,
  // and a workdir's consent record lives on the machine (`SETTINGS_PAGE` is built without `machine: true`).
  const between = withoutComments(parts.between).replace(
    SETTINGS_PAGE_SLOT,
    () =>
      withoutComments(
        // THE TRACES CONSENT'S LINK IS UNREACHABLE HERE (the block is not in this copy) and the slot is filled anyway,
        // so the same template has one spelling on both homes rather than a second one that only this build knows.
        SETTINGS_PAGE.replace(CONSENT_ACCOUNT_SLOT, () => accountAt + "/account/traces"),
      ),
  );
  // THE DOCUMENT'S OWN TWO FILES, AND THE DOCUMENT NAMES THEM (2026-10-19, card t20261019-050119-d344).
  //
  // WHY A FILE AND NOT INLINE, WHICH IS THE OPPOSITE OF WHAT THIS BUILD DID UNTIL TODAY. The document is
  // served `no-cache` and re-fetched on EVERY navigation: measured on the deployed relay client, one
  // session switch transferred ~90 KB and decoded 262 KB, and 247 KB of that 262 was the script and the
  // sheet - each of them byte-identical to the one before it. A file whose NAME carries the hash of its
  // own bytes cannot change under its URL, so it can be served `immutable` for a year and cost a
  // navigation nothing after the first. `loombot` has done exactly this for its own pages since 2026-10-14
  // (`loombot/page_assets.ts` `ASSET_PREFIX`), and the maths library does it on this edge since
  // 2026-10-19 - this is the same rule applied to the two biggest files, not a second answer.
  //
  // THE STYLE IS MINIFIED HERE NOW, WHICH IT WAS NOT: the local build's pages go through `minifyStyle`
  // (`tools/page_build.ts` `renderAssets`) and this document shipped the authored sheet, comments and
  // all - 97,889 bytes of css where the local client served the same rules for less. THE MARKUP TOO: the
  // document's own html comments are stripped (`withoutComments`), the same call the local build's
  // `skeleton` makes, and this is the document that is re-fetched on every navigation, so those bytes
  // were the most expensive ones in the repo.
  //
  // THE ORDER THE TAGS MAKE IS LOAD-BEARING. The maths library is a CLASSIC script and the page's own is
  // a MODULE (`parts.open` carries `type="module"`), and a module runs only after the document is
  // parsed - so the library has always run first and the page sees the whole document. NOT AN IMPORT: an
  // import is a request on the boot path, where one failed fetch leaves a page that looks perfect and
  // does nothing, which is the failure inlining the parser exists to remove.
  //
  // WRITTEN IN AFTER `splitDocument` HAS SEEN THE DOCUMENT, and that is not tidiness: that function
  // refuses a document with a second `<script>`, and these tags are the others.
  // **TWO SHEETS, THE SAME TWO THE DAEMON SERVES** (2026-12-05): the vocabulary every page draws its rows
  // with, and the panel shell. Each is its own hashed file, so the edge and the daemon can be compared
  // file for file and a change to one does not invalidate the other.
  const files = {
    // THE PANEL SCRIPT, NAMED FOR WHAT IT IS: `/assets/panel.js`, the same URL the daemon serves its own
    // (capability-cut) build of `client/panel.js` at.
    script: await remoteFile("panel", "js", script, SHARED_ASSET_PREFIX),
    style: {
      product: await remoteFile(
        "product",
        "css",
        await minifyStyle(SHEET_TEXT.product),
        SHARED_ASSET_PREFIX,
      ),
      panel: await remoteFile(
        "panel",
        "css",
        await minifyStyle(SHEET_TEXT.panel),
        SHARED_ASSET_PREFIX,
      ),
    },
  };
  const libs = { katex: await remoteLib("katex", KATEX_PATH, KATEX_JS, SHARED_ASSET_PREFIX) };
  // THE ACCOUNT, AS A LINE IN THE DOCUMENT AND NOT A BYTE OF THE BUNDLE (`relay/peer/account_origin.ts`
  // carries the argument): the script is a hashed file a browser may keep for a year, so it cannot hold a
  // fact that belongs to the deployment. This line is what a deployment standing beside another account
  // rewrites, and it is the only place the origin appears - the test greps the hashed files for it.
  const origin = accountOriginLine(accountAt);
  const before = '<script src="' + libs.katex.url + '"></script>';
  // THE PAGE'S OWN TAG IS KEPT AND GIVEN A `src` (it is `parts.open`, `type="module"` and all),
  // because the type is what makes the page's code run AFTER the document is parsed - which the settings
  // view below, and every element the page reaches for, depend on.
  const open = parts.open.replace("<script", '<script src="' + files.script.url + '"');
  // THE MANIFEST, AND WHY ONLY THIS DOCUMENT CARRIES IT (2026-11-09, the owner's `B，加`): iOS receives web push
  // only in an app added to the Home Screen (16.4+), and an added page with no manifest has no
  // `display: "standalone"` to read. THE PUSH SUBSCRIPTION WENT BACK TO THE ACCOUNT'S ORIGIN ON 2026-11-10 (card
  // t20261110-160449-671c) AND THIS LINK STAYED ANYWAY, on the lead's ruling: it is five lines of static file on
  // the origin a person ADDS TO THE HOME SCREEN to read this panel in, and a relay app that wants to be one again
  // needs it. It is HERE and not in the shell both homes share because the machine's own document is served at
  // whatever address that machine has - an address that is nobody's stable app. The file it names is written by
  // the relay's build beside `404.html` (`apps/loom-relay/build.ts`), and both names are the seam's.
  // THE SHEETS THIS DOCUMENT DOES NOT ALREADY NAME. `document_shell` writes them from `SHEET_HREF`; the day both
  // spellings became `/assets/`, these two insertions became exact duplicates of them (four link tags, two URLs).
  const head0 = withoutComments(parts.head);
  const needs = (url: string) =>
    head0.includes('href="' + url + '"') ? "" : '<link rel="stylesheet" href="' + url + '">';
  const session = head0 + MANIFEST_LINK +
    needs(files.style.product.url) + needs(files.style.panel.url) + origin +
    between + "<script>\n" + before + open + "</script>" +
    withoutComments(parts.tail);
  // WHAT THIS DOCUMENT MUST NOT DO, checked here rather than assumed: CARRY the code it names. A document
  // with the bundle inside it is the 267,700-byte re-download this change exists to end, and a document
  // that names a file nobody wrote is a blank page. The third case - a document with a script of its own
  // put back inside the seam - is `splitDocument`'s own refusal, above.
  if (
    session.indexOf(files.script.url) < 0 || session.indexOf(files.style.product.url) < 0 ||
    session.indexOf(files.style.panel.url) < 0
  ) {
    throw new Error("the RELAY CLIENT's document does not name the files this build wrote");
  }
  if (session.includes(script) || parts.script.trim() !== "") {
    throw new Error(
      "the RELAY CLIENT's document carries its own code instead of naming the files that hold it",
    );
  }
  const documents: Record<string, string> = { session };
  esbuild.stop();
  return {
    scripts: { app: script },
    css: files.style.product.text + files.style.panel.text,
    documents,
    libs,
    files,
  };
}

if (import.meta.main) {
  const built = await remoteClient();
  console.log(
    "relay client: document " + built.documents.session.length + " bytes, files " +
      [["script", built.files.script], ["product", built.files.style.product], [
        "panel",
        built.files.style.panel,
      ]].map(([name, file]) =>
        name + " " + (file as RemoteFile).text.length + " bytes at " + (file as RemoteFile).url
      ).join(", ") +
      ", libs " + Object.entries(built.libs).map(([name, lib]) =>
        name + " " + lib.text.length + " bytes at " + lib.url
      ).join(" "),
  );
}
