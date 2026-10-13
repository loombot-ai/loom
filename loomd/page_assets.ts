// WHAT A PAGE'S SCRIPT AND STYLE ARE WHEN THEY LEAVE loomd: minified files, built ahead of time, and either
// inside the document or separate from it.
//
// The pages are authored as TypeScript modules that return strings (`web_page_html.ts`, `home_page.ts`,
// `settings_page.ts`), and as authored they are 355 KB for a session page, a third of it comments. A phone
// does not need the prose. `tools/page_build.ts` runs the script and the style of each page through esbuild
// and commits the result as `page_assets.json`; `tests/loomd_page_assets_test.ts` rebuilds it and fails when
// the committed file is stale, which is the pattern `relay/peer/page.js` already follows. The artifact is a
// JSON module rather than a file read from disk because a compiled loomd carries its module graph and not
// the checkout beside it: an `import ... with { type: "json" }` is in the graph, a path next to the binary
// is not.
//
// ONE SHAPE OF DOCUMENT: a `<link>` and a `<script src>` naming files whose URL carries a hash of their bytes and
// whose headers say `immutable`, so a navigation downloads the small document and nothing else. That holds
// through the relay too: the phone's service worker (`relay/peer/sw.ts`) carries the browser's request for a
// file down the tunnel like any other, so a page written into the shell loads its script and style from this
// loomd and not from the relay's origin. A browser with no service worker is refused before it gets here
// (`docs/relay-subresources.md`), which is why there is no self-contained form of the document.
//
// WHAT IS NOT IN A FILE: the per-request values. The session rows and the model's state differ for every
// load, so they are written into the document as two `var` lines (`panelBootLine`, `providerBootLine`) in a
// small script AHEAD of the file, which reads them as globals. Whether this loomd has the dev-only close is
// per-process, so every page has two files, one with the dev-only region cut BEFORE minification (esbuild
// drops the comment markers `stripDevOnly` cuts at) and one with it kept.
import ARTIFACT from "./page_assets.json" with { type: "json" };
import { panelBootLine, providerBootLine } from "./page_boot.ts";
// THE ACCOUNT LINE, the one piece of MARKUP a request writes into a document (`ACCOUNT_SLOT`), and it comes
// from its own small module for exactly the reason the line above comes from `page_boot.ts`: whatever is
// imported here is in the daemon, and the pages' authored scripts are not.
import { ACCOUNT_SLOT, accountBlock, type AccountView, SIGNED_OUT } from "./account_line.ts";

/** The three documents that carry a script of their own. The connect page (`auth.ts`) is not one of them. */
export type PageKind = "session" | "home" | "settings";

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
  /** From after the style to the script's opening tag; the home page's directory is `WORKDIR_SLOT` here. */
  between: string;
  /** The script's opening tag: `<script>` or `<script type="module">`. */
  open: string;
  /** From after the script. */
  tail: string;
}

/** What `tools/page_build.ts` writes and this file reads. */
export interface PageAssets {
  css: Asset;
  scripts: Record<PageKind, { dev: Asset; release: Asset }>;
  pages: Record<PageKind, Skeleton>;
}

/** Where the home page's directory goes in its skeleton: a character no markup or path contains. */
export const WORKDIR_SLOT = "\u0000workdir\u0000";

const ASSETS = ARTIFACT as PageAssets;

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
 * shell that looks finished and does nothing, which is the failure `web_parser_js.ts` inlined the parser to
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

/** What one request changes about a page. */
export interface ServeOptions {
  kind: PageKind;
  /** `registry.list()`: the panel's first paint. */
  rows: unknown;
  /** `provider.state()`: the model control's first paint. */
  provider: unknown;
  /** True when this loomd has the dev-only `/close`, so the dev-only script stays. */
  closeable: boolean;
  /** The directory the home page names; the one request value that lives in the markup. */
  workdir?: string;
  /**
   * WHAT THIS MACHINE'S ACCOUNT IS, for the one line the panel states it in (`accountBlock`). Omitted is
   * `SIGNED_OUT`: a caller that knows nothing about an account is a machine that is not signed in, which is
   * the state `homePage` renders for a one-argument call too - the two cannot disagree.
   */
  account?: AccountView;
}

/**
 * THE DOCUMENT loomd sends for a page: its markup (built without comments, `skeletons` in the artifact), its
 * script and style as the built files (linked, see the top of this file), and the per-request
 * values written in.
 *
 * Nothing here reads the pages' authored source: the daemon carries the markup and the minified files, and
 * the 355 KB of prose-heavy script the markup was written beside stays in the modules only the build and
 * the tests import.
 */
export function servedPage(o: ServeOptions): string {
  const skeleton = ASSETS.pages[o.kind];
  const script = ASSETS.scripts[o.kind][o.closeable ? "dev" : "release"];
  const boot = panelBootLine(o.rows) + "\n" + providerBootLine(o.provider) + "\n";
  // THE SKETCH'S TWO HOLES, and each is filled only where a page has one: the home page's directory
  // (`WORKDIR_SLOT`) and its account line (`ACCOUNT_SLOT`, `account_line.ts`). Every other page carries
  // neither, so both replaces are no-ops there.
  const named = o.workdir === undefined
    ? skeleton.between
    : skeleton.between.replace(WORKDIR_SLOT, () => o.workdir!);
  const between = named.replace(ACCOUNT_SLOT, () => accountBlock(o.account ?? SIGNED_OUT));
  const link = '<link rel="stylesheet" href="' + assetPath("shell", ASSETS.css, "css") + '">';
  const src = ' src="' + assetPath(o.kind, script, "js") + '" onerror="loomScriptFailed(this)">';
  return skeleton.head + link + between + "<script>\n" + boot + SCRIPT_FAILED + "</script>" +
    skeleton.open.slice(0, -1) + src + "</script>" + skeleton.tail;
}
