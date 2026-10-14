// HOW A PAGE'S SCRIPT AND STYLE GET FROM THE CODE THAT AUTHORS THEM TO THE FILES loomd SERVES.
//
//     deno run -A tools/page_build.ts
//
// **THE CLIENT IS REAL MODULES NOW** (`client/`), and this file BUNDLES them. One entry point per page
// (`client/pages/{session,home,settings}.ts`) goes to esbuild with `bundle: true`, so a page's script is
// assembled from a real import graph -- the shared panel, the markdown renderer, the parser it imports
// from `loom/markdown/parse.js`, and the vendored KaTeX it reaches through `client/katex.js` -- rather
// than pasted together out of template literals by this module.
//
// WHAT THE MOVE BOUGHT (2026-10-15). The client's code is `deno fmt`ed and `deno lint`ed, and its NAMES are
// checked by the page gate; `deno check` is the one checker it is deliberately kept out of (the files are
// `.js` -- browser JavaScript with DOM globals and no annotations at all -- and `client/README.md` states
// the measurement behind that). What the move bought besides that:
// an import naming something that no longer exists is a BUILD FAILURE where it used to be a ReferenceError
// in a browser; and two modules that existed only to paste strings together are gone
// (`loomd/web_parser_js.ts`, and `withoutBootLines`/`stripDevOnly` in `loomd/page_boot.ts`, whose two jobs
// -- drop the boot lines, cut the dev-only region -- are now what `define` says and what a bundler does).
//
// **TWO PASSES, AND THE SECOND IS THE POINT.** With `bundle: true` esbuild gives the code MODULE semantics,
// and `minify: true` over that renames a page's TOP-LEVEL names -- which this tree has decided to keep: a
// test that runs a script and calls `drawPanel` by name, and a person reading a stack trace, are both
// better served by names that are still there (`tests/loomd_page_assets_test.ts` asserts three of them).
// So the build bundles with the names INTACT and then minifies the result AS A PLAIN SCRIPT, where a
// top-level name is not a module's to rename. Measured on the session page, release: 81,280 bytes this
// way, 80,584 the way the same code was minified inside its string, and 69,704 with esbuild's own
// identifier mangling -- which is what the names cost, and it is 1% rather than 14%.
//
// LIVES IN tools/, NOT loomd/, because esbuild is a BUILD_ONLY import (`tools/package.ts`): nothing under
// `loom/`, `loomd/` or `relay/` may import it, and the shipped tree is asserted free of it.
import * as esbuild from "esbuild";
import { PAGE } from "../loomd/web_page_html.ts";
import { homePage } from "../loomd/home_page.ts";
import { settingsPage } from "../loomd/settings_page.ts";
import {
  type Asset,
  ENTRIES,
  type PageAssets,
  type PageKind,
  type Skeleton,
  WORKDIR_SLOT,
} from "../loomd/page_assets.ts";
// THE ONE LIBRARY A PAGE LOADS BESIDE ITS OWN SCRIPT, built into the artifact as a file of its own: it is
// read here (this module is the only build-time half) and served by `loomd/page_assets.ts`, which says
// which page loads it. Carried VERBATIM -- see `KATEX_JS` in that module for why.
import { KATEX_JS, KATEX_PATH } from "../loomd/web_katex_js.ts";
// THE ACCOUNT LINE'S HOLE, so the sketch carries a place for it rather than a guess: the state of a
// machine's account is a request fact and the server writes it in (`page_assets.ts` `servedPage`).
import { ACCOUNT_SLOT } from "../loomd/account_line.ts";
// THE TWO CONSTANTS THE CLIENT'S OWN CODE IS BUILT WITH, read from the modules that declare them so the
// page and the server cannot disagree: the signed message's prefix (`device_auth.ts`, the one place it is
// declared) and the door the device signs in at (`auth.ts`, `PAIRING_PREFIX`).
import { PAIRING_PREFIX } from "../loomd/auth.ts";
import { DEVICE_SIG_PREFIX } from "../loomd/device_auth.ts";
import { fromFileUrl } from "@std/path";

/** Where the artifact is written, relative to the repo root. */
export const ARTIFACT_PATH = new URL("../loomd/page_assets.json", import.meta.url);

/**
 * THE REMOTE CLIENT'S ARTIFACT, beside the Worker that serves it (`relay/worker/`, whose wrangler.toml
 * already declares `[assets] directory = "./assets"`). It is committed for the same reason the local one
 * is: the bytes that are served are reviewable, diffable, and provably the ones the sources produce.
 */
export const REMOTE_ARTIFACT_PATH = new URL("../relay/worker/remote_assets.json", import.meta.url);

/** A page as authored, by the kind the server asks for. The home page's directory is a request value. */
function documents(): Record<PageKind, string> {
  return { session: PAGE, home: homePage(WORKDIR_SLOT, ACCOUNT_SLOT), settings: settingsPage() };
}

/** A document cut at its one style and its one script; the pieces are what lies between. */
export interface SplitDocument {
  head: string;
  style: string;
  /**
   * THE SCRIPT ELEMENT'S BODY, and there is never anything in it any more: a page's code is a module under
   * `client/` (`ENTRIES`), and the element is the SEAM the document keeps -- where the tag goes, and which
   * attributes it has. `renderAssets` refuses a document that has put something back.
   */
  script: string;
  between: string;
  /** The script's opening tag, attributes and all: `<script>` or `<script type="module">`. */
  open: string;
  tail: string;
}

/**
 * Cut a page document at its style and its script. Throws unless there is exactly one of each: a second
 * script would be one this build neither minifies nor replaces, and the page would quietly ship it as
 * authored.
 */
export function splitDocument(doc: string): SplitDocument {
  const count = (needle: string) => doc.split(needle).length - 1;
  if (
    count("<style>") !== 1 || count("</style>") !== 1 || count("<script") !== 1 ||
    count("</script>") !== 1
  ) {
    throw new Error("splitDocument: a page document has exactly one <style> and one <script>");
  }
  const styleAt = doc.indexOf("<style>");
  const styleEnd = doc.indexOf("</style>");
  const openAt = doc.indexOf("<script");
  const openEnd = doc.indexOf(">", openAt) + 1;
  const scriptEnd = doc.indexOf("</script>");
  if (!(styleAt < styleEnd && styleEnd < openAt && openAt < scriptEnd)) {
    throw new Error("splitDocument: the style comes first and the script after it");
  }
  return {
    head: doc.slice(0, styleAt),
    style: doc.slice(styleAt + "<style>".length, styleEnd),
    between: doc.slice(styleEnd + "</style>".length, openAt),
    open: doc.slice(openAt, openEnd),
    script: doc.slice(openEnd, scriptEnd),
    tail: doc.slice(scriptEnd + "</script>".length),
  };
}

/**
 * MARKUP WITHOUT ITS COMMENTS. The pages explain themselves at length in HTML comments (a third of a
 * session page's markup), and the browser has no use for them. Applied only to the document's own markup,
 * never to a script or a sheet, where a `<!--` can be code.
 */
function withoutComments(markup: string): string {
  return markup.replace(/<!--[\s\S]*?-->\n?/g, "");
}

/**
 * The markup the daemon carries for a page.
 *
 * A DEV-ONLY REGION IN THE MARKUP IS REFUSED, and it is refused for the reason it always was: the daemon
 * carries this MARKUP and no longer has the text to cut per request. What changed with the move is WHO
 * would have to cut it -- `define` cuts the client's code at BUILD time, and this is markup, so there is
 * no define to ask and a marker here would ship in every release.
 */
function skeleton(parts: SplitDocument, kind: string): Skeleton {
  const markup = parts.head + parts.between + parts.tail;
  if (markup.includes("loomd-dev-only")) {
    throw new Error(kind + ": a dev-only region in the markup cannot be cut per request");
  }
  return {
    head: withoutComments(parts.head),
    between: withoutComments(parts.between),
    open: parts.open,
    tail: withoutComments(parts.tail),
  };
}

async function hashOf(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest).slice(0, 8), (b) => b.toString(16).padStart(2, "0"))
    .join("");
}

async function asset(text: string): Promise<Asset> {
  return { hash: await hashOf(text), text };
}

/**
 * THE THREE BARE SPECIFIERS `relay/peer_crypto.ts` IMPORTS, pointed at the module `deno bundle` flattened
 * for them (`relay/peer/noble.ts` is the seam and carries the whole argument). esbuild resolves relative
 * paths and nothing else, so without this the remote client -- which is the only client that reaches the
 * tunnel's transport -- cannot be built at all. THE QUANTITY IS WHAT MATTERS: the same bytes the phone's
 * page runs, from the same `deno.lock`, rather than a second implementation of the same cipher.
 */
const NOBLE_JS = fromFileUrl(new URL("../relay/peer/noble.js", import.meta.url));

/** The three specifiers, at that one file: it exports exactly the names `peer_crypto.ts` asks for. */
const NOBLE_ALIAS: Record<string, string> = {
  "@noble/ciphers/chacha.js": NOBLE_JS,
  "@noble/hashes/hkdf.js": NOBLE_JS,
  "@noble/hashes/sha2.js": NOBLE_JS,
};

/**
 * WHICH `remote.js` A PASS GETS, and it is a FILE and not a define. The remote client's half is
 * `client/remote.js` -- the worker it answers and the tunnel it holds -- and every line of it is a static
 * import of `relay/`. **A DEFINE CANNOT CUT AN IMPORT, MEASURED 2026-10-14:** building the local client with
 * `LOOM_REMOTE` itself as `false` still put the transport and `@noble` in the local artifact, because a
 * module whose top level calls a function is not one a bundler may drop -- the session page went from
 * 81,503 to 143,800 bytes, none of it reachable. So the local pass is handed the file that has nothing in
 * it (`client/remote.local.js`, whose whole body is the no-op `startRemote`), and the remote pass the real
 * one. ONE WORD HERE, rather than a rule every later edit to the remote half has to remember.
 */
const LOCAL_REMOTE = fromFileUrl(new URL("../client/remote.local.js", import.meta.url));

/**
 * THE SWAP ITSELF, as a plugin because esbuild's own `alias` refuses a relative specifier (measured:
 * "Invalid alias name: \"./remote.js\""). `panel.js` imports `./remote.js` and calls `startRemote()` in
 * BOTH builds -- that call is what keeps the local client's bytes unchanged -- and this is what the two
 * passes read it as. `null` leaves esbuild alone, so a future module of another name is not caught here.
 */
function localRemote(): esbuild.Plugin {
  return {
    name: "loom-local-remote",
    setup(build) {
      build.onResolve(
        { filter: /remote\.js$/ },
        (args) =>
          args.path !== REMOTE_SPECIFIER || args.kind === "entry-point"
            ? null
            : { path: LOCAL_REMOTE },
      );
    },
  };
}

/** The one specifier the plugin above answers for, and the one `panel.js` writes. */
const REMOTE_SPECIFIER = "./remote.js";

/**
 * WHAT `define` TELLS THE CLIENT'S CODE, and there are three names.
 *
 * `LOOM_DEV_ONLY` is the ONE difference between the two files a page has, where a marker in the text and
 * `stripDevOnly` used to be: the dev-only control sits inside `if (LOOM_DEV_ONLY)`, the release is built
 * with `false`, and the branch -- and the functions only it reaches -- are gone from the bytes.
 *
 * The other two used to be interpolated into a string: `deviceSessionScript(door)` took the door as an
 * argument because `auth.ts` interpolated that literal back. A module cannot be built by its caller -- the
 * values have to be constants of the build -- so they are defines, read from the modules that declare
 * them (`device_auth.ts`, `auth.ts`), which is where they cannot drift.
 */
function defines(devOnly: boolean): Record<string, string> {
  return {
    LOOM_DEV_ONLY: devOnly ? "true" : "false",
    LOOM_DEVICE_PREFIX: JSON.stringify(DEVICE_SIG_PREFIX),
    LOOM_DOOR: JSON.stringify(PAIRING_PREFIX),
  };
}

/** What a caller may ask `clientBundle` for. */
export interface BundleOptions {
  /** The entry point, from the repo root. Defaults to the session page's. */
  entry?: string;
  /** True for the file a server with the dev-only routes serves. False (the default) for a release. */
  devOnly?: boolean;
  /**
   * MINIFIED (the default) IS WHAT IS SERVED. `false` is the RIG: a bundle with the names and the
   * statement structure a person -- or `new Function` in a fake DOM -- can read, which is what the page
   * rigs run. Both go through the same bundler with the same defines, so a rig cannot disagree with the
   * file a browser gets about what the code IS.
   */
  minify?: boolean;
  /**
   * TRUE FOR THE CLIENT THE EDGE SERVES (`docs/client-split-step2.md`, 2b), false for the one a loomd
   * serves. It picks WHICH `client/remote.js` a pass bundles (see `localRemote` above for the measurement
   * that made it a file rather than a define); every other input is the same, so the two artifacts differ by
   * exactly that file's contents and there is no second client to keep in step.
   */
  remote?: boolean;
}

/**
 * One page's script, as bytes: the bundle of its entry point.
 *
 * Throws when the output would end the script element it goes into. esbuild escapes the first of these in
 * strings it knows about; this is the check that it did, on the output.
 */
export async function clientBundle(o: BundleOptions = {}): Promise<string> {
  const built = await esbuild.build({
    entryPoints: [o.entry ?? ENTRIES.session],
    bundle: true,
    // ESM, AND THE ENTRY POINTS EXPORT NOTHING: what comes out is a flat script with a scope of its own and
    // no import or export statement left, which is exactly what both kinds of page element can run (the
    // session page's is `type="module"`, the others are classic). See the note at the top on why the
    // minifier is not run over it here.
    format: "esm",
    write: false,
    minify: false,
    define: defines(o.devOnly ?? false),
    alias: NOBLE_ALIAS,
    plugins: o.remote === true ? [] : [localRemote()],
    charset: "utf8",
    legalComments: "none",
    logLevel: "warning",
  });
  const flat = built.outputFiles[0].text;
  const code = (o.minify ?? true)
    ? (await esbuild.transform(flat, {
      loader: "js",
      minify: true,
      legalComments: "none",
      charset: "utf8",
      sourcefile: (o.entry ?? ENTRIES.session) + ".js",
    })).code
    : flat;
  if (/<\/script|<!--/i.test(code)) {
    throw new Error(
      (o.entry ?? ENTRIES.session) + ": a script terminator or a comment opener survived the build",
    );
  }
  return code;
}

/** One page's script, as it goes on the wire: built, and asserted to be a script rather than a module. */
async function served(entry: string, devOnly: boolean, remote = false): Promise<string> {
  const text = await clientBundle({ entry, devOnly, remote });
  if (/^[\t ]*(?:import|export)\b/m.test(text)) {
    throw new Error(entry + ": the served script carries an import or export statement");
  }
  return text;
}

async function minifyStyle(source: string): Promise<string> {
  const out = await esbuild.transform(source, {
    loader: "css",
    minify: true,
    legalComments: "none",
    charset: "utf8",
  });
  if (/<\/style/i.test(out.code)) throw new Error("the minified style contains </style");
  return out.code;
}

/**
 * THE DOOR'S OWN HALF, AS TEXT A DOCUMENT CAN CARRY, for the one page that cannot fetch it: /pairing is
 * answered before a session exists, and every file under /assets is behind the same door as the pages
 * (`tests/loomd_page_assets_test.ts` checks the 401), so the pairing page's script is INLINE and must be.
 *
 * THE EXPORT STATEMENT IS DROPPED, because these bytes are not a module of their own: they are the top of
 * the pairing page's one `<script type="module">`, and the page's own code follows them in that module, so
 * `var loomDevice` is in scope without being exported -- which is what the `var loomDevice = (function ()`
 * the string used to carry did. `client/device.js` is the only source of these bytes; the panel imports
 * the same module, so the two pages cannot drift about what a device signs.
 */
/**
 * A BUNDLE AS A SCRIPT THAT IS NOT A MODULE OF ITS OWN: the export statement is dropped.
 *
 * A PAGE'S ENTRY POINT EXPORTS NOTHING, so the bytes that are SERVED never carry this line -- and they may
 * not, because two of the three page scripts are CLASSIC (`<script>`, not `type="module"`), where an
 * `export` statement is a SyntaxError that would leave the page blank. The two places that need the drop are
 * the ones that put a bundle inside something else: `/pairing`'s inline script (`inlineDevice`) and the test
 * rig, which runs a bundle through `new Function`.
 */
export function withoutExports(text: string): string {
  const stripped = text.replace(/\nexport \{[^}]*\};\s*$/, "\n");
  if (stripped === text) throw new Error("the bundle did not export anything to strip");
  return stripped;
}

export async function inlineDevice(): Promise<string> {
  return withoutExports(
    await clientBundle({ entry: "client/device.js", devOnly: false, minify: false }),
  );
}

/** Build every file. Pure apart from esbuild's own worker, which it stops before it returns. */
/**
 * The same pages, built for the OTHER home. `remote` reaches the one file the two builds disagree about; every
 * other input -- the sources, the entries, the documents -- is the one the local build uses, which is what
 * makes "one program, two builds" a fact rather than an intention (`tests/relay_remote_assets_test.ts`).
 */
export async function renderAssets(remote = false): Promise<PageAssets> {
  const docs = documents();
  let css: string | null = null;
  const scripts: Partial<PageAssets["scripts"]> = {};
  const pages: Partial<PageAssets["pages"]> = {};
  for (const kind of Object.keys(docs) as PageKind[]) {
    const parts = splitDocument(docs[kind]);
    // ONE SHEET FOR EVERY PAGE, which is what lets a navigation between them reuse it. If a page ever
    // carries its own, it needs its own file, and this stops rather than serving the wrong sheet.
    if (css === null) css = parts.style;
    else if (css !== parts.style) throw new Error(kind + " has a style of its own");
    // THE SEAM, NOT A PLACE FOR CODE. A document that carries a script of its own is a page whose code was
    // put back into a string, and it would ship beside the bundle instead of in it: stop.
    if (parts.script.trim() !== "") {
      throw new Error(
        kind +
          ": the document carries a script of its own; a page's code is a module under client/",
      );
    }
    pages[kind] = skeleton(parts, kind);
    // WHAT IS SERVED IS A SCRIPT AND NOT A MODULE OF ITS OWN, and this is where that is enforced rather
    // than assumed: `/` and `/settings` are CLASSIC script elements, where an `export` statement is a
    // SyntaxError that leaves the page blank. A page's entry point exports nothing and its imports are
    // already resolved, so this can only fail if one of those two stops being true.
    scripts[kind] = {
      dev: await asset(await served(ENTRIES[kind], true, remote)),
      release: await asset(await served(ENTRIES[kind], false, remote)),
    };
  }
  esbuild.stop();
  return {
    css: await asset(await minifyStyle(css ?? "")),
    scripts: scripts as PageAssets["scripts"],
    // NOT RUN THROUGH THE MINIFIER, unlike everything else here: it is minified upstream already, esbuild
    // over it measured 500 bytes off 273,144 and would strip the line that names the version, and passing
    // it through unchanged is what makes the artifact, the page-script gate, the fake-DOM rig and the
    // browser read the same bytes. `web_katex_js.ts` argues it where the bytes are built.
    libs: { katex: { source: KATEX_PATH, asset: await asset(KATEX_JS) } },
    inline: { device: await asset(await inlineDevice()) },
    pages: pages as PageAssets["pages"],
  };
}

/** The artifact's bytes: one asset per line of JSON, so a diff names the file that changed. */
export function renderJson(assets: PageAssets): string {
  return JSON.stringify(assets, null, 1) + "\n";
}

if (import.meta.main) {
  const assets = await renderAssets();
  await Deno.writeTextFile(ARTIFACT_PATH, renderJson(assets));
  // BOTH, ALWAYS, from one command: a task that built only one of them would let the other go stale in
  // silence, and the artifact tests would then be reporting on a build nobody ran.
  const remoteAssets = await renderAssets(true);
  await Deno.writeTextFile(REMOTE_ARTIFACT_PATH, renderJson(remoteAssets));
  const sizes = Object.entries(assets.scripts).map(([kind, v]) =>
    kind + " " + v.release.text.length + "/" + v.dev.text.length
  );
  const libs = Object.entries(assets.libs).map(([name, l]) => name + " " + l.asset.text.length);
  const inline = Object.entries(assets.inline).map(([name, a]) => name + " " + a.text.length);
  console.log(
    "loomd/page_assets.json: css " + assets.css.text.length + ", js (release/dev) " +
      sizes.join(", ") + ", libs " + libs.join(", ") + ", inline " + inline.join(", "),
  );
}
