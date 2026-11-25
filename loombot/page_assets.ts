// WHAT A PAGE'S SCRIPT AND STYLE ARE WHEN THEY LEAVE loombot: minified files, built ahead of time, and either
// inside the document or separate from it.
//
// The page is authored as TypeScript modules that return strings (`shared/web_page_html.ts` is the one
// document, and the settings sheet comes from `shared/settings_view.ts`), and as authored they are 355 KB for
// a session page, a third of it comments. A phone
// does not need the prose. `tools/page_build.ts` runs the script and the style of each page through esbuild
// and commits the result as `page_assets.json`; `tests/loombot_page_assets_test.ts` rebuilds it and fails when
// the committed file is stale. (`relay/peer/page.js` and its byte-compare test followed the same pattern and
// were deleted with the phone page on 2026-10-19; the other live instance is loom-hq's `relay_assets_test.ts`
// over the client's document.) The artifact is a
// JSON module rather than a file read from disk because a compiled loombot carries its module graph and not
// the checkout beside it: an `import ... with { type: "json" }` is in the graph, a path next to the binary
// is not.
//
// ONE SHAPE OF DOCUMENT: a `<link>` and a `<script src>` naming files whose URL carries a hash of their bytes and
// whose headers say `immutable`, so a navigation downloads the small document and nothing else. The script and
// the style are always FILES this loombot serves at its own origin, never an inlined copy, which is why there is
// no self-contained form of the document. It held through the relay while the relay served this page: the
// document was CARRIED there and its two holes were filled down the tunnel like anything else -- and document
// and holes are ONE retirement (2026-10-17; `loombot/routes.ts` keeps the tombstone for the route that filled
// them).
//
// WHAT IS NOT IN A FILE: the per-request values. The session rows and the model's state differ for every
// load, so they are written into the document as two `var` lines (`panelBootLine`, `providerBootLine`) in a
// small script AHEAD of the file, which reads them as globals. Whether this loombot has the dev-only close is
// per-process, so every page has two files, one with the dev-only region cut BEFORE minification (esbuild
// drops the comment markers `stripDevOnly` cuts at) and one with it kept.
import ARTIFACT from "./page_assets.json" with { type: "json" };
import { panelBootLine, providerBootLine } from "./page_boot.ts";
// THE ACCOUNT LINE, the one piece of MARKUP a request writes into a document (`ACCOUNT_SLOT`), and it comes
// from its own small module for exactly the reason the line above comes from `page_boot.ts`: whatever is
// imported here is in the daemon, and the pages' authored scripts are not.
import {
  ACCOUNT_SLOT,
  accountBlock,
  type AccountView,
  SIGNED_OUT,
} from "../shared/account_line.ts";
// THE SHEET IS IN EVERY DOCUMENT THIS DAEMON SERVES (card t20261022-t20261023-024629-d583), and its open
// state is the one per-request fact a BUILD cannot write: the slot and the spellings of it come from the
// module the build inserts the markup from, so the two cannot disagree about what "open" looks like.
import {
  CONSENT_ACCOUNT_SLOT,
  CONSENT_DEFAULT,
  consentState,
  type ConsentView,
  VIEW_STATE_SLOT,
  viewState,
} from "../shared/settings_view.ts";
// AND THE PRIVATE-INFO PAGE (2026-11-24), on the same terms and with one difference worth naming: this module
// imports the two SLOTS and never the page's rows, because the rows are rendered by the caller out of
// `loom/pii.ts` (`ServeOptions.pii`). Nothing here can read a value, so nothing here can print one.
import { PII_SLOT, PII_STATE_SLOT } from "../shared/pii_view.ts";

/** THE ONE DOCUMENT loombot SERVES, and the name stays because the artifact's maps are keyed by it.
 *
 * TWO UNTIL 2026-10-23, and the one that went is the reason this file got simpler: `settings` was a document
 * of its own at `/settings`, with a bundle of its own, while the same machine's model was also a sheet on
 * the edge - two ways to change one setting, and which one you got depended on where you were sitting.
 * Xiaohu: unify DOWN, the sheet wins everywhere (card t20261022-t20261023-024629-d583). So `/`, `/session/<id>`,
 * `/settings`, `/settings/models` and `/settings/devices` are all THIS document, and the sheet opens on the
 * `#settings` fragment (`routes.ts` `page()`).
 *
 * A UNION OF ONE RATHER THAN A DELETED TYPE: `pages`, `scripts` and `ENTRIES` are keyed by it, and the
 * key is what a second document would be added as. */
export type PageKind = "session";

/** One served file: its bytes and the hash of them that its URL carries. */
export interface Asset {
  /** The first 16 hex digits of the SHA-256 of `text`: 64 bits, which is not a security property here. */
  hash: string;
  text: string;
}

/** A page's markup around its one style and one script, comments removed. */
export interface Skeleton {
  /** Everything before the style. */
  head: string;
  /** From after the style to the script's opening tag: the account line and the panel's first paint live here. */
  between: string;
  /** The script's opening tag: `<script>` or `<script type="module">`. */
  open: string;
  /** From after the script. */
  tail: string;
}

/**
 * A FILE A PAGE LOADS BEFORE ITS OWN SCRIPT: the bytes, and the repo file they are built from.
 *
 * `source` is carried here rather than written into the page builders because it is a fact about the BUILD:
 * it is what a reader of the artifact, and a failure in `page_script_names.ts`, should be told to open.
 */
export interface LibAsset {
  /** The path in the repo the bytes come from, which is also what a failure names. */
  source: string;
  asset: Asset;
}

/** What `tools/page_build.ts` writes and this file reads. */
export interface PageAssets {
  css: Asset;
  scripts: Record<PageKind, { dev: Asset; release: Asset }>;
  /**
   * THE LIBRARIES A PAGE LOADS BESIDE ITS OWN SCRIPT, by name -- `BEFORE` below says which page wants
   * which. They are built like the pages are and served from the same hashed URLs, and they are the reason
   * a page's own script no longer carries someone else's bytes: editing the page does not change these, and
   * a new library does not change the page.
   */
  libs: Record<string, LibAsset>;
  /**
   * SCRIPT TEXT A PAGE CARRIES INLINE, by name, and there is exactly one: `/pairing` is answered before a
   * session exists and every file under /assets is behind the same door as the pages (the 401
   * `tests/loombot_page_assets_test.ts` checks), so the door's own half -- `client/device.js`, built by
   * `tools/page_build.ts` `inlineDevice` -- is written INTO that document's module script by `auth.ts`.
   *
   * The only part of the client that is not a URL: everything else here is a file with a hashed name.
   */
  inline: Record<string, Asset>;
  pages: Record<PageKind, Skeleton>;
}

const ASSETS = ARTIFACT as PageAssets;

/**
 * THE ARTIFACT'S LIBRARIES, and the one field that may be absent: an artifact built before there were any
 * (a stale `page_assets.json`) has no `libs`. Absence is not repaired here -- what is not in the artifact
 * is not a file this daemon can serve, and pretending otherwise is how a 404 becomes a mystery -- and it is
 * not fatal either: the document loads nothing, the page degrades to the LaTeX source on screen, and the
 * page-script gate names the use of the name (`scriptsBefore` below). It is also what lets the BUILD import
 * this module: `tools/page_build.ts` writes the artifact, and it reads `PageAssets` from here.
 */
const LIBS: Record<string, LibAsset> = ASSETS.libs ?? {};

/** The inline scripts, by name: `INLINE.device` is what `auth.ts` writes into /pairing's document. */
export const INLINE: Record<string, string> = Object.fromEntries(
  Object.entries(ASSETS.inline ?? {}).map(([name, a]) => [name, a.text]),
);

/**
 * THE CLIENT MODULE EACH PAGE'S SCRIPT IS, under `client/`. One entry point per page, and the whole of
 * what that page's script is made of is an import of it -- `tools/page_build.ts` bundles it and
 * `loombot/page_script_names.ts` walks it.
 *
 * IT LIVES HERE rather than beside the bundler because two readers need it and one of them may not import
 * esbuild (`tools/package.ts`: nothing under loom/_, loombot/ or relay/ may): the build and the gate read
 * THIS list, so a page cannot be built from one module and checked over another.
 */
export const ENTRIES: Record<PageKind, string> = {
  session: "client/pages/session.js",
};

/** THE ONE DOCUMENT'S NAME IN THE ARTIFACT'S MAPS, spelled once: `servedPage` reads `pages`, `scripts` and
 * the asset URL from it, and it is the reason none of them needs a kind argument any more. */
const DOCUMENT: PageKind = "session";

/** Where the files are served; the route in `routes.ts` and the URLs in the documents both come from here. */
export const ASSET_PREFIX = "/assets/";

function assetPath(name: string, asset: Asset, ext: "js" | "css"): string {
  return ASSET_PREFIX + name + "." + asset.hash + "." + ext;
}

/** Every served file by its URL path, built once: a lookup is a Map hit, not a scan of the artifact. */
const FILES = new Map<string, { type: string; text: string }>();
FILES.set(assetPath("shell", ASSETS.css, "css"), {
  type: "text/css; charset=utf-8",
  text: ASSETS.css.text,
});
for (const [kind, variants] of Object.entries(ASSETS.scripts)) {
  for (const asset of [variants.dev, variants.release]) {
    FILES.set(assetPath(kind, asset, "js"), {
      type: "text/javascript; charset=utf-8",
      text: asset.text,
    });
  }
}
for (const [name, lib] of Object.entries(LIBS)) {
  FILES.set(assetPath(name, lib.asset, "js"), {
    type: "text/javascript; charset=utf-8",
    text: lib.asset.text,
  });
}

/**
 * WHAT THE DOCUMENT LOADS BEFORE ITS OWN SCRIPT, by name.
 *
 * This is the one fact a page's own bytes cannot supply, and it is written here because it is a decision
 * and not a derivation: the script typesets maths with KaTeX, so the document loads that file ahead of it.
 *
 * THE ORDER IS WHY IT IS A `<script src>` AND NOT AN IMPORT. The page's script is a MODULE, which the
 * browser runs only after the document is parsed; a classic script with a src runs as soon as it arrives,
 * so one written first in the document has always run first, and `katex` is defined by the time the page's
 * script reads it. An import would be a request on the boot path instead, which is the failure
 * inlining the parser exists to remove: one failed fetch and the page looks perfect and does nothing.
 *
 * TWO READERS, ONE LIST. `servedPage` writes the tags from it, and `loombot/page_script_names.ts` -- the gate
 * on the page scripts -- asks the same list what each page's script is preceded by, so a name the library
 * declares resolves instead of being reported missing. There is no second list to drift: take a name off
 * here and the tag leaves the document, the declaration leaves the gate's input, and the gate names the use
 * of it. `tests/page_script_names_test.ts` proves that by taking it away.
 */
const BEFORE: readonly string[] = ["katex"];

/** One file a page loads before its own script: the URL a document names, and the bytes at it. */
export interface PreScript {
  name: string;
  url: string;
  /** Where in the repo the bytes come from (`LibAsset.source`), which a failure names. */
  source: string;
  text: string;
}

const PRE_SCRIPTS: PreScript[] = BEFORE.flatMap((name) => {
  const lib = LIBS[name];
  // A NAME THE ARTIFACT HAS NO FILE FOR IS SKIPPED RATHER THAN INVENTED: the document then names no such
  // script and the page-script gate reports the use of the name, which is the loud half and the only
  // honest one. `tests/page_script_names_test.ts` proves it by taking the library away.
  if (lib === undefined) return [];
  return [{
    name,
    url: assetPath(name, lib.asset, "js"),
    source: lib.source,
    text: lib.asset.text,
  }];
});

/** The files the one document loads ahead of its own script, in the order it writes them. */
export function scriptsBefore(): PreScript[] {
  return PRE_SCRIPTS;
}

/**
 * THE ANSWER FOR `GET /assets/<name>.<hash>.<ext>`, or null when that is not a file this build has.
 *
 * The hash is in the URL, so a given URL names one byte sequence for ever and the browser may keep it for
 * a year without asking. An unknown hash is a 404 and not "the current file": serving other bytes under a
 * URL that promised these is exactly what `immutable` forbids.
 */
export function assetResponse(path: string): Response | null {
  const file = FILES.get(path);
  if (file === undefined) return null;
  return new Response(file.text, {
    headers: {
      "content-type": file.type,
      "cache-control": "public, max-age=31536000, immutable",
      "x-content-type-options": "nosniff",
    },
  });
}

/**
 * THE SCRIPT THAT TELLS A PERSON THE PAGE'S SCRIPT DID NOT ARRIVE. A page whose script failed to load is a
 * shell that looks finished and does nothing, which is the failure the parser is inlined into the page to
 * avoid; a separate file brings that request back, so the failure gets a sentence on the screen. It is
 * classic and inline so that it runs even when the file does not, and it names no colour of the theme
 * because the theme's own sheet may be the thing that failed.
 */
const SCRIPT_FAILED = `function loomScriptFailed(el) {
  var note = document.createElement('p');
  note.setAttribute('role', 'alert');
  note.style.cssText = 'position:fixed;top:0;left:0;right:0;margin:0;padding:12px;background:#b00;color:#fff';
  note.textContent = 'loom could not load its script (' + el.getAttribute('src') + '). Reload to try again.';
  document.body.appendChild(note);
}
`;

/** What one request changes about a page - and NO KIND: there is one document (`PageKind` above). */
export interface ServeOptions {
  /** `registry.list()`: the panel's first paint. */
  rows: unknown;
  /**
   * `provider.state()`: the model control's first paint, and the sheet's own state (`FirstPaint` below).
   * The one field this module reads is read HERE rather than in `routes.ts`, so the boot line and the sheet
   * cannot be given different answers; the rest of the object travels to `providerBootLine` untouched.
   */
  provider: unknown;
  /**
   * True when this loombot has the dev-only `/apis/close`, so the dev page's script — the one file, of the
   * two the build makes, that carries the control — is the half served. A release answers false, and how
   * this loombot knows it is a release is `resolveProd`'s rule (`loom/flags.ts`): a bundle is one.
   */
  closeable: boolean;
  /**
   * WHAT THIS MACHINE'S ACCOUNT IS, for the one line the panel states it in (`accountBlock`). Omitted is
   * `SIGNED_OUT`: a caller that knows nothing about an account is a machine that is not signed in, which is
   * the state the document states for itself too - the two cannot disagree.
   */
  account?: AccountView;
  /**
   * TRUE WHEN THIS REQUEST CAME DOWN THE MACHINE'S RELAY LINK (`auth.ts` `viaRelay`), which is what makes
   * the reader a PHONE. It does one thing: it keeps the Bind/Unbind form off the account line, because a
   * phone holds no credential that could authorise one (`account_line.ts` argues it at length).
   */
  onRelay?: boolean;
  /**
   * **THIS WORKDIR'S UPLOAD CONSENT, READ AT RENDER TIME** (card t20261022-t20261023-042640-be0c): the
   * settings sheet's traces section states it in the bytes, so a page whose script never runs still reads
   * whether uploads are on, since when, and which directory the switch is about - the same argument
   * `VIEW_STATE_SLOT` below makes for the model's empty state.
   *
   * The value comes from `consent_api.ts` `consentView`, the SAME projection `GET /apis/consent` answers,
   * so the document and the route cannot disagree about a record. Omitted is "unread": a caller that knows
   * nothing about a workdir's record must not draw one as OFF, because OFF and NOT ASKED are different
   * facts and only one of them is true.
   */
  consent?: ConsentView;
  /**
   * Where the ACCOUNT SERVICE is, for the one link the consent section carries (`account -> traces`): the
   * consent page there is the OTHER decision - whether loom may USE what was stored - and the address is
   * never hard-coded. On the machine it is `routes.ts`'s `accountsAt` (`ACCOUNT_ORIGIN`, default read from
   * `account.ts`); on the edge it is the document's own `LOOM_ACCOUNT_ORIGIN` line (`tools/client_build.ts`).
   * Omitted leaves the link root-relative, which is what a caller that has not said where the account is
   * deserves.
   */
  accountOrigin?: string;
  /**
   * **THE PRIVATE-INFO LIST, RENDERED FROM `loom/pii.ts` BY THE CALLER** (2026-11-24). A string of markup and
   * never the entries themselves, because the ONE thing this document must not be able to do is carry a
   * value: `piiRows` returns a name, a marker and the SHAPES of the forms, and the caller renders those. A
   * slot that took the entries would put `literal` one template mistake away from the page.
   *
   * Omitted is an empty list, which is also what the build writes into the artifact: a document with no `/pii`
   * behind it (the relay client, and every test that serves the machine's page without a home) shows an empty
   * page rather than a page that claims entries it does not have.
   */
  pii?: string;
  /**
   * TRUE ON `/pii` ITSELF, and it is the ONE thing that opens the private-info page: every other address
   * serves it shut, exactly as `VIEW_STATE_SLOT` serves the settings sheet (`viewState`). The address is the
   * state (`routes.ts` answers `/pii` with this same document), so a reload, a bookmark and Back all land on
   * the page rather than on the app with the page shut.
   */
  piiOpen?: boolean;
}

/** `<origin>/account/traces`, with the trailing slashes of an origin counted once rather than twice. */
function accountTracesHref(origin: string | undefined): string {
  return (origin ?? "").trim().replace(/\/+$/, "") + "/account/traces";
}

/** THE ONE FIELD OF `provider.state()` A DOCUMENT READS: the empty state's own sentence, present only when
 * this machine has no model configured (`provider_api.ts` `NO_MODEL_YET`). */
export interface FirstPaint {
  empty?: string;
}

/** Whether the sheet is OPEN in the bytes of this document: true exactly when that sentence is there. */
function sheetOpen(provider: unknown): boolean {
  return typeof provider === "object" && provider !== null &&
    typeof (provider as FirstPaint).empty === "string";
}

/**
 * THE DOCUMENT loombot sends for a page: its markup (built without comments, `skeletons` in the artifact), its
 * script and style as the built files (linked, see the top of this file), and the per-request
 * values written in.
 *
 * Nothing here reads the pages' authored source: the daemon carries the markup and the minified files, and
 * the 355 KB of prose-heavy script the markup was written beside stays in the modules only the build and
 * the tests import.
 */
/**
 * THE ONE STRING A SKETCH ASKS FOR.
 *
 * `servedPage` below substitutes them into the document it sends, and that is the only caller left: it used
 * to be one of TWO, because the edge's worker asked this machine for them over the tunnel (`routes.ts`
 * `/slots`) and substituted them into the SAME sketch -- the remote client was the same page built from the
 * same artifact. THAT ROUTE IS GONE (2026-10-17, its tombstone is in `routes.ts`), and the drift it risked
 * went with it: an edge that rendered its own account line could disagree with this one invisibly on the
 * machine and visibly on a phone.
 *
 * IT WAS TWO UNTIL 2026-10-22: the home page's sketch had a hole for the directory this loombot works in
 * (`WORKDIR_SLOT`), and it went with the page, because the session document that replaced it is the same
 * document the relay client serves and that one has no directory to name.
 */
export function pageSlots(
  o: { account?: AccountView; onRelay?: boolean; accountOrigin?: string },
): { account: string } {
  // THE ACCOUNT PAGE'S ADDRESS TRAVELS WITH THE ROW (2026-10-29): the panel's account line is now the
  // door to the account page, and `o.accountOrigin` is the same value this file already hands the
  // settings sheet's traces link (`accountsAt` in `routes.ts`, read once at boot) - one answer, two
  // readers, and a staging stack's door does not point at production.
  return {
    account: accountBlock(o.account ?? SIGNED_OUT, o.onRelay === true, o.accountOrigin ?? ""),
  };
}

export function servedPage(o: ServeOptions): string {
  const skeleton = ASSETS.pages[DOCUMENT];
  // WHICH HALF OF THE BUILD THIS DOCUMENT LINKS — one boolean, from `routes.ts`'s `closeable`, so the control
  // and the route it calls cannot disagree. The halves are two FILES built by `tools/page_build.ts` (the
  // release's `LOOM_DEV_ONLY` is false, so the control and the functions only it reaches are gone from its
  // bytes); this is a choice between two artifacts and never a cut made in these bytes. A published 0.3.2
  // made this choice wrong — it served the dev half, 116,480 bytes with the control in it, and the release
  // half sat unused in the same artifact (card t20261029-013212-1c76).
  const script = ASSETS.scripts[DOCUMENT][o.closeable ? "dev" : "release"];
  const boot = panelBootLine(o.rows) + "\n" + providerBootLine(o.provider) + "\n";
  // THE SKETCH'S ONE HOLE: the account line (`ACCOUNT_SLOT`, `account_line.ts`), filled per request because
  // which account a machine holds is not a fact of the build. THE VALUE COMES FROM `pageSlots` ABOVE.
  const slots = pageSlots(o);
  // **AND THE SHEET'S OWN STATE, WHICH IS THE FIRST PICTURE** (card t20261022-t20261023-024629-d583): a
  // machine with NO MODEL sends the document with the settings card already OPEN, so the sentence "No model
  // is configured yet" is on the screen before the script runs - with JavaScript off, on a phone while the
  // bundle is still arriving, and in a reader that never runs it. It is the SAME projection the boot line
  // below is written from, read once, so a document cannot say "no model" in its markup and draw a model
  // in its sidebar.
  //
  // A MISSING SLOT IS A STALE ARTIFACT and replaces nothing: the sheet then stays shut and
  // `tests/loombot_page_assets_test.ts` is the gate that says the artifact is behind (`viewState` is where
  // the two spellings live).
  const between = skeleton.between
    .replace(VIEW_STATE_SLOT, () => viewState(sheetOpen(o.provider)))
    .replace(CONSENT_DEFAULT, () => consentState(o.consent ?? { state: "unread" }))
    .replace(CONSENT_ACCOUNT_SLOT, () => accountTracesHref(o.accountOrigin))
    .replace(ACCOUNT_SLOT, () => slots.account)
    // AND THE PRIVATE-INFO PAGE'S TWO HOLES (2026-11-24), on the same rule: the list is this moment's, and the
    // open state is the ADDRESS this document was served at. A missing slot replaces nothing, which is why
    // `tests/loombot_page_assets_test.ts` refuses a stale artifact (the build writes both).
    .replace(PII_STATE_SLOT, () => o.piiOpen === true ? "" : " shut")
    .replace(PII_SLOT, () => o.pii ?? "");
  const link = '<link rel="stylesheet" href="' + assetPath("shell", ASSETS.css, "css") + '">';
  const src = ' src="' + assetPath(DOCUMENT, script, "js") + '" onerror="loomScriptFailed(this)">';
  // THE LIBRARIES, AHEAD OF THE PAGE'S SCRIPT (`BEFORE` above says which and why the order is load-bearing)
  // and with NO onerror of their own: SCRIPT_FAILED is a sentence for a page that does nothing and says
  // nothing, and a library that does not arrive is not that -- the math path draws the LaTeX source
  // instead, so a red 'could not load its script' banner over a page that works would be a lie.
  const before = scriptsBefore()
    .map((s) => '<script src="' + s.url + '"></script>')
    .join("");
  return skeleton.head + link + between + "<script>\n" + boot + SCRIPT_FAILED + "</script>" +
    before +
    skeleton.open.slice(0, -1) + src + "</script>" + skeleton.tail;
}
