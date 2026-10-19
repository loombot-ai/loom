// WHAT A PAGE'S SCRIPT AND STYLE ARE WHEN THEY LEAVE loomd: minified files, built ahead of time, and either
// inside the document or separate from it.
//
// The pages are authored as TypeScript modules that return strings (`shared/web_page_html.ts`, `home_page.ts`,
// `settings_page.ts`), and as authored they are 355 KB for a session page, a third of it comments. A phone
// does not need the prose. `tools/page_build.ts` runs the script and the style of each page through esbuild
// and commits the result as `page_assets.json`; `tests/loomd_page_assets_test.ts` rebuilds it and fails when
// the committed file is stale. (`relay/peer/page.js` and its byte-compare test followed the same pattern and
// were deleted with the phone page on 2026-10-19; the other live instance is loom-hq's `relay_assets_test.ts`
// over the client's document.) The artifact is a
// JSON module rather than a file read from disk because a compiled loomd carries its module graph and not
// the checkout beside it: an `import ... with { type: "json" }` is in the graph, a path next to the binary
// is not.
//
// ONE SHAPE OF DOCUMENT: a `<link>` and a `<script src>` naming files whose URL carries a hash of their bytes and
// whose headers say `immutable`, so a navigation downloads the small document and nothing else. The script and
// the style are always FILES this loomd serves at its own origin, never an inlined copy, which is why there is
// no self-contained form of the document. It held through the relay while the relay served this page: the
// document was CARRIED there and its two holes were filled down the tunnel like anything else -- and document
// and holes are ONE retirement (2026-10-17; `loomd/routes.ts` keeps the tombstone for the route that filled
// them).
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
import {
  ACCOUNT_SLOT,
  accountBlock,
  type AccountView,
  SIGNED_OUT,
} from "../shared/account_line.ts";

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
   * `tests/loomd_page_assets_test.ts` checks), so the door's own half -- `client/device.js`, built by
   * `tools/page_build.ts` `inlineDevice` -- is written INTO that document's module script by `auth.ts`.
   *
   * The only part of the client that is not a URL: everything else here is a file with a hashed name.
   */
  inline: Record<string, Asset>;
  pages: Record<PageKind, Skeleton>;
}

/** Where the home page's directory goes in its skeleton: a character no markup or path contains. */
export const WORKDIR_SLOT = "\u0000workdir\u0000";

const ASSETS = ARTIFACT as PageAssets;

/**
 * THE ARTIFACT'S LIBRARIES, and the one field that may be absent: an artifact built before there were any
 * (a stale `page_assets.json`) has no `libs`. Absence is not repaired here -- what is not in the artifact
 * is not a file this daemon can serve, and pretending otherwise is how a 404 becomes a mystery -- and it is
 * not fatal either: the document loads nothing, the page degrades to the LaTeX source on screen, and the
 * page-script gate names the use of the name (`scriptsBefore` below). It is also what lets the BUILD import
 * this module: `tools/page_build.ts` writes the artifact, and it reads `PageAssets` and `WORKDIR_SLOT` from
 * here.
 */
const LIBS: Record<string, LibAsset> = ASSETS.libs ?? {};

/** The inline scripts, by name: `INLINE.device` is what `auth.ts` writes into /pairing's document. */
export const INLINE: Record<string, string> = Object.fromEntries(
  Object.entries(ASSETS.inline ?? {}).map(([name, a]) => [name, a.text]),
);

/**
 * THE CLIENT MODULE EACH PAGE'S SCRIPT IS, under `client/`. One entry point per page, and the whole of
 * what that page's script is made of is an import of it -- `tools/page_build.ts` bundles it and
 * `loomd/page_script_names.ts` walks it.
 *
 * IT LIVES HERE rather than beside the bundler because two readers need it and one of them may not import
 * esbuild (`tools/package.ts`: nothing under loom/_, loomd/ or relay/ may): the build and the gate read
 * THIS list, so a page cannot be built from one module and checked over another.
 */
export const ENTRIES: Record<PageKind, string> = {
  session: "client/pages/session.js",
  home: "client/pages/home.js",
  settings: "client/pages/settings.js",
};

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
 * WHAT EACH PAGE LOADS BEFORE ITS OWN SCRIPT, by name.
 *
 * This is the one fact a page's own bytes cannot supply, and it is written here because it is a decision
 * and not a derivation: the session page's script typesets maths with KaTeX, so its document loads that
 * file ahead of the script.
 *
 * THE ORDER IS WHY IT IS A `<script src>` AND NOT AN IMPORT. The page's script is a MODULE, which the
 * browser runs only after the document is parsed; a classic script with a src runs as soon as it arrives,
 * so one written first in the document has always run first, and `katex` is defined by the time the page's
 * script reads it. An import would be a request on the boot path instead, which is the failure
 * inlining the parser exists to remove: one failed fetch and the page looks perfect and does nothing.
 *
 * TWO READERS, ONE LIST. `servedPage` writes the tags from it, and `loomd/page_script_names.ts` -- the gate
 * on the page scripts -- asks the same list what each page's script is preceded by, so a name the library
 * declares resolves instead of being reported missing. There is no second list to drift: take a name off
 * here and the tag leaves the document, the declaration leaves the gate's input, and the gate names the use
 * of it. `tests/page_script_names_test.ts` proves that by taking it away.
 */
const BEFORE: Record<PageKind, string[]> = { session: ["katex"], home: [], settings: [] };

/** One file a page loads before its own script: the URL a document names, and the bytes at it. */
export interface PreScript {
  name: string;
  url: string;
  /** Where in the repo the bytes come from (`LibAsset.source`), which a failure names. */
  source: string;
  text: string;
}

const PRE_SCRIPTS = new Map<PageKind, PreScript[]>(
  (Object.keys(BEFORE) as PageKind[]).map((kind) => [
    kind,
    BEFORE[kind].flatMap((name) => {
      const lib = LIBS[name];
      // A NAME THE ARTIFACT HAS NO FILE FOR IS SKIPPED RATHER THAN INVENTED: the document then names no
      // such script and the page-script gate reports the use of the name, which is the loud half and the
      // only honest one. `tests/page_script_names_test.ts` proves it by taking the library away.
      if (lib === undefined) return [];
      return [{
        name,
        url: assetPath(name, lib.asset, "js"),
        source: lib.source,
        text: lib.asset.text,
      }];
    }),
  ]),
);

/** The scripts a page's own script is preceded by, in the order the document writes them. */
export function scriptsBefore(kind: PageKind): PreScript[] {
  return PRE_SCRIPTS.get(kind) ?? [];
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

/** What one request changes about a page. */
export interface ServeOptions {
  kind: PageKind;
  /** `registry.list()`: the panel's first paint. */
  rows: unknown;
  /** `provider.state()`: the model control's first paint. */
  provider: unknown;
  /** True when this loomd has the dev-only `/apis/close`, so the dev-only script stays. */
  closeable: boolean;
  /** The directory the home page names; the one request value that lives in the markup. */
  workdir?: string;
  /**
   * WHAT THIS MACHINE'S ACCOUNT IS, for the one line the panel states it in (`accountBlock`). Omitted is
   * `SIGNED_OUT`: a caller that knows nothing about an account is a machine that is not signed in, which is
   * the state `homePage` renders for a one-argument call too - the two cannot disagree.
   */
  account?: AccountView;
  /**
   * TRUE WHEN THIS REQUEST CAME DOWN THE MACHINE'S RELAY LINK (`auth.ts` `viaRelay`), which is what makes
   * the reader a PHONE. It does one thing: it keeps the Bind/Unbind form off the account line, because a
   * phone holds no credential that could authorise one (`account_line.ts` argues it at length).
   */
  onRelay?: boolean;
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
/**
 * THE TWO STRINGS A SKETCH ASKS FOR.
 *
 * `servedPage` below substitutes them into the document it sends, and that is the only caller left: it used
 * to be one of TWO, because the edge's worker asked this machine for them over the tunnel (`routes.ts`
 * `/slots`) and substituted them into the SAME sketch -- the remote client was the same page built from the
 * same artifact. THAT ROUTE IS GONE (2026-10-17, its tombstone is in `routes.ts`), and the drift it risked
 * went with it: an edge that rendered its own account line could disagree with this one invisibly on the
 * machine and visibly on a phone.
 *
 * `workdir` is undefined for every page but the home page -- which is to say, for every page whose sketch has
 * no `WORKDIR_SLOT`. A caller substitutes each value only where its own copy of the artifact HAS the hole, and
 * `between` below is where this side decides that.
 */
export function pageSlots(o: { workdir?: string; account?: AccountView; onRelay?: boolean }): {
  workdir: string | null;
  account: string;
} {
  return {
    workdir: o.workdir ?? null,
    account: accountBlock(o.account ?? SIGNED_OUT, o.onRelay === true),
  };
}

export function servedPage(o: ServeOptions): string {
  const skeleton = ASSETS.pages[o.kind];
  const script = ASSETS.scripts[o.kind][o.closeable ? "dev" : "release"];
  const boot = panelBootLine(o.rows) + "\n" + providerBootLine(o.provider) + "\n";
  // THE SKETCH'S TWO HOLES, and each is filled only where a page has one: the home page's directory
  // (`WORKDIR_SLOT`) and its account line (`ACCOUNT_SLOT`, `account_line.ts`). Every other page carries
  // neither, so both replaces are no-ops there. THE VALUES COME FROM `pageSlots` ABOVE, whose comment says
  // who else used to be answered with them and why nobody is now.
  const slots = pageSlots(o);
  const named = o.workdir === undefined
    ? skeleton.between
    : skeleton.between.replace(WORKDIR_SLOT, () => slots.workdir!);
  const between = named.replace(ACCOUNT_SLOT, () => slots.account);
  const link = '<link rel="stylesheet" href="' + assetPath("shell", ASSETS.css, "css") + '">';
  const src = ' src="' + assetPath(o.kind, script, "js") + '" onerror="loomScriptFailed(this)">';
  // THE LIBRARIES, AHEAD OF THE PAGE'S SCRIPT (`BEFORE` above says which and why the order is load-bearing)
  // and with NO onerror of their own: SCRIPT_FAILED is a sentence for a page that does nothing and says
  // nothing, and a library that does not arrive is not that -- the math path draws the LaTeX source
  // instead, so a red 'could not load its script' banner over a page that works would be a lie.
  const before = scriptsBefore(o.kind)
    .map((s) => '<script src="' + s.url + '"></script>')
    .join("");
  return skeleton.head + link + between + "<script>\n" + boot + SCRIPT_FAILED + "</script>" +
    before +
    skeleton.open.slice(0, -1) + src + "</script>" + skeleton.tail;
}
