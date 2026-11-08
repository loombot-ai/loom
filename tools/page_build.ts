// HOW A PAGE'S SCRIPT AND STYLE GET FROM THE CODE THAT AUTHORS THEM TO THE FILES loombot SERVES.
//
//     deno run -A tools/page_build.ts
//
// **THE CLIENT IS REAL MODULES NOW** (`client/`), and this file BUNDLES them. The document's entry point
// (`client/pages/session.js`, the ONLY one since 2026-10-23) goes to esbuild with `bundle: true`, so a
// page's script is
// assembled from a real import graph -- the shared panel, the markdown renderer, the parser it imports
// from `loom/markdown/parse.js`, and the vendored KaTeX it reaches through `client/katex.js` -- rather
// than pasted together out of template literals by this module.
//
// WHAT THE MOVE BOUGHT (2026-10-15). The client's code is `deno fmt`ed and `deno lint`ed, and its NAMES are
// checked by the page gate; `deno check` is the one checker it is deliberately kept out of (the files are
// `.js` -- browser JavaScript with DOM globals and no annotations at all -- and `client/README.md` states
// the measurement behind that). The other thing it bought: an import naming something that does not exist
// is a BUILD FAILURE rather than a ReferenceError in a browser, and nothing has to paste bytes together to
// get a page's script -- dropping the boot lines is what `define` says, and the dev-only region is a
// bundler's job.
//
// **TWO PASSES, AND THE SECOND IS THE POINT.** With `bundle: true` esbuild gives the code MODULE semantics,
// and `minify: true` over that renames a page's TOP-LEVEL names -- which this tree has decided to keep: a
// test that runs a script and calls `drawPanel` by name, and a person reading a stack trace, are both
// better served by names that are still there (`tests/loombot_page_assets_test.ts` asserts three of them).
// So the build bundles with the names INTACT and then minifies the result AS A PLAIN SCRIPT, where a
// top-level name is not a module's to rename. Measured on the session page, release: 81,280 bytes this
// way, 80,584 the way the same code was minified inside its string, and 69,704 with esbuild's own
// identifier mangling -- which is what the names cost, and it is 1% rather than 14%.
//
// LIVES IN tools/, NOT loombot/, because esbuild is a BUILD_ONLY import (`tools/package.ts`): nothing under
// `loom/`, `loombot/` or `relay/` may import it, and the system tree is asserted free of it.
import * as esbuild from "esbuild";
import { dirname, resolve } from "@std/path";
import { PAGE } from "../shared/web_page_html.ts";
import { MACHINE_SETTINGS_VIEW } from "../shared/settings_view.ts";
import {
  type Asset,
  ENTRIES,
  type PageAssets,
  type PageKind,
  type Skeleton,
} from "../loombot/page_assets.ts";
// THE ONE LIBRARY A PAGE LOADS BESIDE ITS OWN SCRIPT, built into the artifact as a file of its own: it is
// read here (this module is the only build-time half) and served by `loombot/page_assets.ts`, which says
// which page loads it. Carried VERBATIM -- see `KATEX_JS` in that module for why.
import { KATEX_JS, KATEX_PATH } from "../loombot/web_katex_js.ts";
// THE TWO CONSTANTS THE CLIENT'S OWN CODE IS BUILT WITH, read from the modules that declare them so the
// page and the server cannot disagree: the signed message's prefix (`device_auth.ts`, the one place it is
// declared) and the door the device signs in at (`auth.ts`, `PAIRING_PREFIX`).
import { PAIRING_PREFIX } from "../loombot/auth.ts";
import { DEVICE_SIG_PREFIX } from "../loombot/device_auth.ts";

/** Where the artifact is written, relative to the repo root. */
export const ARTIFACT_PATH = new URL("../loombot/page_assets.json", import.meta.url);

/** THE ONE DOCUMENT AS AUTHORED. `PageKind` has one member, and this map is how a second one would arrive:
 * its markup beside this line, its entry point in `ENTRIES`, and nothing else. */
function documents(): Record<PageKind, string> {
  return { session: PAGE };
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
export function withoutComments(markup: string): string {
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
  if (markup.includes("loombot-dev-only")) {
    throw new Error(kind + ": a dev-only region in the markup cannot be cut per request");
  }
  return {
    head: withoutComments(parts.head),
    between: withoutComments(parts.between),
    open: parts.open,
    tail: withoutComments(parts.tail),
  };
}

/**
 * THE FAMILY'S ONE ASSET HASH: the first 8 bytes of SHA-256, hex. Exported because the RELAY CLIENT's build
 * names a file with it too (`tools/client_build.ts` `remoteLib`) -- the two clients serve the same KaTeX
 * bytes under the same hash, and a second hash function would be a second answer to "are these the same
 * file?".
 */
export async function hashOf(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest).slice(0, 8), (b) => b.toString(16).padStart(2, "0"))
    .join("");
}

async function asset(text: string): Promise<Asset> {
  return { hash: await hashOf(text), text };
}

/**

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
    // THE LOCAL BUILD'S ONE CAPABILITY, and it is what the page gates code on: a machine may revoke a
    // device, so the device list is here, and it is the only such name this build declares. The two that
    // were declared beside it had no reader and no consumer - `client/AGENT.md` says what they were and
    // why they are gone (census docs/dev-vs-release-2026-10-29.md, F4).
    LOOM_CAPS_DEVICES: "true",
    // **NO SETTINGS-VIEW DEFINE ANY MORE** (card t20261022-t20261023-024629-d583): the sheet is both homes'
    // settings view now, so `client/panel.js` has no branch left for `define` to cut. What still differs
    // between the two clients is CAPABILITY - `LOOM_CAPS_DEVICES` above, which folds the device list out of
    // the edge's bytes - and that difference is chosen.
  };
}

/**
 * A SPECIFIER SUBSTITUTION, AS AN esbuild PLUGIN.
 *
 * `onResolve` answers an import with a path of this build's choosing. The map's keys are the specifier as it
 * is WRITTEN in the source (`./platform.js`) and the values are resolved against the importing file, so one
 * entry fixes every importer at once - which is the property that makes "one source, two builds" work without
 * the page knowing which build it is in.
 *
 * `filter` is any specifier and the map decides: a specifier not in the map is returned to esbuild untouched.
 */
function substitute(map: Record<string, string>): esbuild.Plugin {
  return {
    name: "substitute",
    setup(build) {
      build.onResolve({ filter: /^\.\// }, (args) => {
        const to = map[args.path];
        if (to === undefined) return null;
        // `args.importer` IS AN ABSOLUTE PATH and not a URL, which is how this failed the first time
        // ("Invalid URL"). `resolve` against the importing file's directory is what a relative
        // specifier means, and esbuild takes an absolute path back.
        return { path: resolve(dirname(args.importer), to) };
      });
    },
  };
}

/** What a caller may ask `clientBundle` for. */
export interface BundleOptions {
  /** The entry point, from the repo root. Defaults to the session page's. */
  entry?: string;
  /**
   * WHAT A RELATIVE SPECIFIER MEANS TO THIS BUILD: resolved to this other path, wherever it is imported
   * from, and only in this build.
   *
   * The client is ONE source and TWO builds (`docs/client-split.md`): `panel.js` imports `./platform.js`
   * and never asks which home it is in. loombot's build leaves it alone and gets the local platform; the
   * edge's build points it at `./platform.relay.js`, which is the only file that may reach the relay.
   * THIS is the mechanism - not a substitution pass, which is what the retired remote half needed.
   *
   * IT IS A PLUGIN AND NOT esbuild's `alias`, WHICH I FIRST REACHED FOR AND WHICH DOES NOT WORK HERE:
   * `alias` refuses a relative name ("Invalid alias name: \"./platform.js\"") because it is for PACKAGE
   * names. `onResolve` runs before resolution and can answer with any path, which is what a relative
   * substitution needs. Measured by running it, 2026-10-17, after this comment said `alias`.
   */
  alias?: Record<string, string>;
  /**
   * SPECIFIERS THAT ARE PACKAGE NAMES, substituted with esbuild's own `alias` - which refuses a RELATIVE
   * name ("Invalid alias name: \"./platform.js\"") and is exactly right for a bare one.
   *
   * `@noble/...` arrives here because `deno.json` declares it as JSR and esbuild reads no import map;
   * the caller bundles the real thing with `deno bundle` first and hands esbuild that file.
   */
  packages?: Record<string, string>;
  /**
   * EXTRA `define` NAMES FOR THIS BUILD. The capability names a page gates code on (`LOOM_CAPS_*`) are
   * BUILD-TIME CONSTANTS so esbuild can fold the branch out - the design says "更小更快", and a runtime
   * object would only stop it being drawn while the bytes still shipped.
   */
  defines?: Record<string, string>;
  /** True for the file a server with the dev-only routes serves. False (the default) for a release. */
  devOnly?: boolean;
  /**
   * MINIFIED (the default) IS WHAT IS SERVED. `false` is the RIG: a bundle with the names and the
   * statement structure a person -- or `new Function` in a fake DOM -- can read, which is what the page
   * rigs run. Both go through the same bundler with the same defines, so a rig cannot disagree with the
   * file a browser gets about what the code IS.
   */
  minify?: boolean;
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
    define: { ...defines(o.devOnly ?? false), ...(o.defines ?? {}) },
    ...(o.packages ? { alias: o.packages } : {}),
    plugins: o.alias ? [substitute(o.alias)] : [],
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
async function served(entry: string, devOnly: boolean): Promise<string> {
  const text = await clientBundle({ entry, devOnly });
  if (/^[\t ]*(?:import|export)\b/m.test(text)) {
    throw new Error(entry + ": the served script carries an import or export statement");
  }
  return text;
}

/**
 * THE ONE STYLE, MINIFIED, through the same minifier for both clients: the local build's pages call
 * this and so does the RELAY CLIENT's document (`tools/client_build.ts`) - one answer to what the
 * sheet is, and one place where a `</style` that survived the minifier is refused.
 */
export async function minifyStyle(source: string): Promise<string> {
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
 * (`tests/loombot_page_assets_test.ts` checks the 401), so the pairing page's script is INLINE and must be.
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
export async function renderAssets(): Promise<PageAssets> {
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
    const skel = skeleton(parts, kind);
    // **THE SHEET, SHUT, IN THE ONE DOCUMENT** (card t20261022-t20261023-024629-d583). It goes at the END of
    // `between` - after the panel and the scrim, before the script - so document order paints it over both
    // (this page sets no z-index anywhere and `tests/web_test.ts` pins that zero), and the CLIENT build puts
    // the edge's copy in exactly the same place (`tools/client_build.ts`).
    //
    // THE MACHINE'S OWN SECTIONS COME WITH IT: the daemon pair and the devices, which the edge's document
    // does not carry because a phone cannot act on them. `servedPage` fills the open state per request -
    // a machine with no model sends this card already open, which is the first picture requirement 3 of the
    // card is about - so what is built here is the markup with the state still a hole.
    pages[kind] = {
      ...skel,
      between: skel.between + withoutComments(MACHINE_SETTINGS_VIEW) + "\n",
    };
    // WHAT IS SERVED IS A SCRIPT AND NOT A MODULE OF ITS OWN, and this is where that is enforced rather than
    // assumed: the document's `<script type="module">` runs the bytes as a module and `withoutExports`
    // (`/pairing`'s inline half, the rig) strips a trailing export from one, but a BUNDLE that still names an
    // import would be a request nobody made on the page's boot path. The entry point exports nothing and its
    // imports are already resolved, so this can only fail if one of those two stops being true.
    scripts[kind] = {
      dev: await asset(await served(ENTRIES[kind], true)),
      release: await asset(await served(ENTRIES[kind], false)),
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
  const sizes = Object.entries(assets.scripts).map(([kind, v]) =>
    kind + " " + v.release.text.length + "/" + v.dev.text.length
  );
  const libs = Object.entries(assets.libs).map(([name, l]) => name + " " + l.asset.text.length);
  const inline = Object.entries(assets.inline).map(([name, a]) => name + " " + a.text.length);
  console.log(
    "loombot/page_assets.json: css " + assets.css.text.length + ", js (release/dev) " +
      sizes.join(", ") + ", libs " + libs.join(", ") + ", inline " + inline.join(", "),
  );
  // AND IT WRITES THE FILE, WHICH IT DID NOT UNTIL 2026-10-17.
  //
  // This is the artifact loombot SERVES, and the test that guards it says `loombot/page_assets.json is stale:
  // run `deno run -A tools/page_build.ts`` when it is. That instruction was WRONG: this block only printed,
  // so the file had been hand-written since it was last in step - git history has commits called 'page assets:
  // rebuilt after the merge' with nothing in the tree that could rebuild it. A refusal that names a command
  // which cannot do what it says is worse than no refusal: it costs the person who believes it a round of
  // 'I ran it and nothing changed', and then a hand-edit of a 700 KB machine-generated file.
  await Deno.writeTextFile(ARTIFACT_PATH, renderJson(assets));
}
