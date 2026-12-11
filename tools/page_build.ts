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
import { SHEET_TEXT } from "../shared/sheet_text.ts";
import { THEME_CSS } from "../shared/theme.ts";
import { MACHINE_SETTINGS_PAGE, SETTINGS_PAGE_SLOT } from "../shared/settings_view.ts";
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
  if (count("<script") !== 1 || count("</script>") !== 1) {
    throw new Error("splitDocument: a page document has exactly one <script>");
  }
  // **A PAGE THAT NAMES ITS SHEETS HAS NO <style> AT ALL** (2026-12-05). The panel used to carry its whole
  // sheet inline; it links two files now, the way every page of the site does, so this cuts at nothing and
  // `style` comes back empty. A page that still carries one is cut as before - the door does.
  const styleAt = doc.indexOf("<style>");
  const styleEnd = styleAt < 0 ? styleAt : doc.indexOf("</style>");
  const openAt = doc.indexOf("<script");
  const openEnd = doc.indexOf(">", openAt) + 1;
  const scriptEnd = doc.indexOf("</script>");
  if (!(styleAt < openAt && openAt < scriptEnd)) {
    throw new Error("splitDocument: the style, if any, comes first and the script after it");
  }
  return {
    // **WITH NO <style> THE CUT IS THE HEAD'S CLOSE TAG** (2026-12-05): a page that names its sheets has no
    // style to cut at, and everything after `</head>` is the body - which is where the settings page's slot
    // lives. Cutting at the script would put the whole body in `head`, and the slot would be replaced in a
    // string nothing serves.
    head: doc.slice(0, styleAt < 0 ? doc.indexOf("</head>") + "</head>".length : styleAt),
    style: styleAt < 0 ? "" : doc.slice(styleAt + "<style>".length, styleEnd),
    // **THE BODY IS THE GAP WHEN THERE IS NO <style>** (2026-12-05): `between` is what sits between the head
    // and the script, and on a page that names its sheets that is the whole body.
    between: styleAt < 0
      ? doc.slice(doc.indexOf("</head>") + "</head>".length, openAt)
      : doc.slice(styleEnd + "</style>".length, openAt),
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
    ? await minifyScript(flat, (o.entry ?? ENTRIES.session) + ".js")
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
 * **`/loom.js`: LOOM'S COMPONENTS, AS THE MODULE AN APP PAGE IMPORTS** (2026-12-11, card 89b0).
 *
 * An app page is bytes loom did not build - an MCP server hands them over - so it can import only a FIXED
 * name, never a hashed one, and it has to draw loom's own class names (`.block`, `.blocktitle`, `.loom-menu`)
 * without carrying a second copy of the code that makes them. This is that copy, and there is ONE of it:
 * `client/block.js`, the same file the panel imports.
 *
 * ESM, WITH THE EXPORTS KEPT - which is the one difference from `served()` below: a page script must leave no
 * import or export statement behind, and this file's whole usefulness is `import { Block } from "/loom.js"`.
 *
 * IT IS NOT HASHED, for the reason `/theme.css` is not: the document that names it is not built with it.
 */
export async function loomModule(): Promise<string> {
  const built = await esbuild.build({
    entryPoints: [new URL("../client/block.js", import.meta.url).pathname],
    bundle: true,
    format: "esm",
    write: false,
    minify: true,
    legalComments: "none",
    charset: "utf8",
  });
  const text = built.outputFiles[0].text;
  // AN EMPTY MODULE WOULD BE THE QUIETEST FAILURE: a page that imports nothing draws nothing, and the page
  // that imports it is not loom's to check. The export is what makes the file worth serving at all.
  if (!/\bBlock\b[^;]*/.test(text) || !/export/.test(text)) {
    throw new Error("/loom.js came out without an export, so no page could use it");
  }
  esbuild.stop();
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
 * ONE MINIFIER FOR A PLAIN SCRIPT, because two kinds of caller want exactly these options: `clientBundle`
 * below (after its bundle pass, which is the two-pass decision at the top of this file) and a caller that
 * has a file which is ALREADY a plain script and must not be bundled again - an app's own `app.js` copied
 * into a deploy (`loom-hq/apps/loombot-homepage`). The refusal is the same one a page needs: an artifact
 * that would end the `<script>` element it goes into must not be written at all.
 */
export async function minifyScript(source: string, sourcefile: string): Promise<string> {
  const out = await esbuild.transform(source, {
    loader: "js",
    minify: true,
    legalComments: "none",
    charset: "utf8",
    sourcefile,
  });
  if (/<\/script|<!--/i.test(out.code)) {
    throw new Error(sourcefile + ": a script terminator or a comment opener survived the minifier");
  }
  return out.code;
}

/** WHAT A BROWSER DOWNLOADS, of a text: its gzip'd length, from the platform's own compressor. */
export async function gzipBytes(text: string): Promise<number> {
  const gz = new Blob([new TextEncoder().encode(text)]).stream()
    .pipeThrough(new CompressionStream("gzip"));
  return (await new Response(gz).arrayBuffer()).byteLength;
}

/** One row of the size table a build prints: what the artifact is, its bytes, and its gzip'd bytes. */
export interface SizeRow {
  artifact: string;
  bytes: number;
  gzip: number;
}

/** THE TABLE, ALIGNED, ONE ROW PER ARTIFACT (card t20261109-053307-f3e2): bytes, then gzip. */
export function sizeTable(rows: SizeRow[]): string {
  const thousands = (n: number) => String(n).replace(/\B(?=(\d{3})+$)/g, ",");
  const widths = rows.map((r) => thousands(r.bytes).length);
  const byteWidth = Math.max(...widths);
  const nameWidth = Math.max(...rows.map((r) => r.artifact.length));
  const gzipWidth = Math.max(...rows.map((r) => thousands(r.gzip).length));
  return rows.map((r) =>
    "  " + r.artifact.padEnd(nameWidth) + "  " + thousands(r.bytes).padStart(byteWidth) +
    " bytes  " + thousands(r.gzip).padStart(gzipWidth) + " gzip"
  ).join("\n");
}

/**
 * A MINIFIED ARTIFACT, ASSERTED RATHER THAN ASSUMED (card t20261109-053307-f3e2).
 *
 * WHY THIS IS NOT "THE FILE IS SMALL". A size passes by accident: a build that shipped half the code is
 * small, and one measured against the wrong baseline is small. So there are three signatures, and the
 * artifact has to hold all of them:
 *
 *   1. A PROBE IS GONE. A `probe` names a binding the SOURCE declares, and the minifier renames a LOCAL
 *      binding - so that name in the artifact means the minifier did not run over it. The probe is checked
 *      against the source FIRST: a check whose evidence quietly expired (the binding was renamed, so the
 *      probe holds nothing) FAILS here instead of passing forever.
 *   2. A MARKER IS THERE. Something the artifact must still serve - a class the page's markup uses, a name
 *      the page's own code calls - asserted present. An empty artifact, or the wrong file read at the
 *      right path, therefore cannot satisfy signature 1 by holding no bytes at all.
 *   3. THE SHAPE. bytes per line. MEASURED on 2026-11-09: the session page's release script is 118,947
 *      bytes over 32 lines (~3,700 bytes per line) and the sheet 27,110 over 2 (~13,500), while the same
 *      code unminified is 40-80 bytes per line, one statement per line.
 *
 * WHAT IT DOES NOT CLAIM: TOP-LEVEL NAMES SURVIVE THIS BUILD on purpose - see the note at the top of this
 * file, and `tests/loombot_page_assets_test.ts` asserts `function drawPanel` is still there - so a probe
 * has to be a LOCAL. A top-level name is a marker, not a probe.
 */
export interface MinifySignature {
  /** `source` is a path from the repo root, and the identifier must still be declared in it. */
  probes: { source: string; identifier: string }[];
  /** Strings the artifact MUST carry: the proof that the bytes read are the artifact they claim to be. */
  markers: string[];
  /** The floor for bytes per line. Default 1,000: no unminified artifact of this tree reaches it. */
  bytesPerLine?: number;
}

export function assertMinified(label: string, text: string, sig: MinifySignature): void {
  const floor = sig.bytesPerLine ?? 1000;
  for (const probe of sig.probes) {
    const source = Deno.readTextFileSync(new URL("../" + probe.source, import.meta.url));
    const word = new RegExp("\\b" + probe.identifier + "\\b");
    if (!word.test(source)) {
      throw new Error(
        label + ": the minification probe `" + probe.identifier + "` is no longer declared in " +
          probe.source + ", so this check holds nothing. Name a binding that is still there - " +
          "this assertion is not allowed to pass on expired evidence.",
      );
    }
    if (word.test(text)) {
      throw new Error(
        label + ": `" + probe.identifier + "` survived from " + probe.source +
          " into the artifact, so the minifier did not rename a local binding: these bytes are NOT " +
          "minified (run `deno task build` and read why it stopped)",
      );
    }
  }
  for (const marker of sig.markers) {
    if (!text.includes(marker)) {
      throw new Error(
        label + ": the artifact does not contain `" + marker +
          "`, which it must serve - so what was " +
          "measured is not this artifact, or it lost a byte it cannot lose",
      );
    }
  }
  const lines = text.split("\n").length;
  const perLine = text.length / lines;
  if (perLine < floor) {
    throw new Error(
      label + ": " + Math.round(perLine) + " bytes per line over " + lines +
        " lines, below the floor of " +
        floor +
        " - an unminified artifact's shape (one statement per line). Nothing in this build " +
        "forgave whitespace surviving",
    );
  }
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
  // THREE SPELLINGS, AND EACH ONE IS A DIFFERENT THING (card t20261109-053307-f3e2):
  //
  //   `\nexport { a, b };`      an unminified bundle. `a` and `b` are already in the scope the page's code
  //                            follows in, so the line is dropped.
  //   `export{a,b};`            the same line after `minify`: no newline, no spaces. Also dropped.
  //   `export{v as loomDevice}` the one `minify` makes when a bundle EXPORTS a binding: esbuild renames the
  //                            binding and keeps the exported name as an alias, because an importer knows it
  //                            by that name. Dropping this line would leave the page's code calling
  //                            `loomDevice` with nothing bound, so the export becomes a plain binding:
  //                            `var loomDevice=v;`.
  //
  // UNTIL 2026-11-09 THIS KNEW ONLY THE FIRST SPELLING, and that is why the inline half went out with the
  // minifier OFF (3,112 bytes rather than 2,040): the strip would have thrown on minified bytes, so the
  // minifier was switched off instead of the strip being taught. An exception a person can remove is not an
  // exception, it is a step that forgot.
  const found = /\n?export\s*\{([^}]*)\};?\s*$/.exec(text);
  if (found === null) throw new Error("the bundle did not export anything to strip");
  const rebind = (found[1].split(",") as string[])
    .map((pair) => pair.trim())
    .filter((pair) => /\sas\s/.test(pair))
    .map((pair) => {
      const [from, to] = pair.split(/\s+as\s+/);
      return "var " + to + "=" + from + ";";
    })
    .join("");
  return text.slice(0, found.index) + rebind;
}

export async function inlineDevice(): Promise<string> {
  // MINIFIED, AND IT WAS NOT UNTIL 2026-11-09: `withoutExports` only knew the unminified `export { ... };`
  // spelling, so these bytes went out as esbuild's pretty output (3,112 bytes, measured) to keep the strip
  // working. With the strip taught the aliased spelling the minifier is back on, and the name the /pairing
  // page's own code calls - `loomDevice` - is REBOUND to what the minifier called it (`var loomDevice=v;`)
  // rather than assumed to survive.
  return withoutExports(
    await clientBundle({ entry: "client/device.js", devOnly: false, minify: true }),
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
    // **THE SETTINGS PAGE GOES WHERE ITS SLOT IS** (2026-11-24), and the slot is now the top level of the body:
    // the page is a view of the app rather than a page in the drawer (the owner, 2026-11-25), and
    // `shared/web_page_html.ts` puts `SETTINGS_PAGE_SLOT` after `#panel` and last in the body - outside the drawer
    // and over everything with no z-index. This build does not care where the slot is; it fills it. The machine's
    // copy carries its own blocks - the devices, the traces switch and the daemon's pair - which the edge's does not.
    //
    // A SLOT THAT IS NOT THERE IS A BUILD THAT WOULD SERVE A DRAWER WITH NO SETTINGS PAGE, so it stops here rather
    // than serving a page whose `Settings` row opens nothing.
    if (skel.between.indexOf(SETTINGS_PAGE_SLOT) < 0) {
      throw new Error(
        kind + ": the document carries no settings page slot (" + SETTINGS_PAGE_SLOT + ")",
      );
    }
    pages[kind] = {
      ...skel,
      between: skel.between.replace(
        SETTINGS_PAGE_SLOT,
        () => withoutComments(MACHINE_SETTINGS_PAGE),
      ),
    }; // WHAT IS SERVED IS A SCRIPT AND NOT A MODULE OF ITS OWN, and this is where that is enforced rather than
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
    // **TWO FILES, EACH HASHED ON ITS OWN** (2026-12-05): a change to a row's rule does not invalidate the
    // panel's shell in a browser's cache, and a page that wants only the vocabulary does not pay for the shell.
    css: {
      product: await asset(await minifyStyle(SHEET_TEXT.product)),
      panel: await asset(await minifyStyle(SHEET_TEXT.panel)),
    },
    // *** AND THE SHEET AN APP PAGE LINKS, WHICH IS NOT ONE OF THE TWO ABOVE (2026-12-09, card e768). ***
    // `/theme.css` is a FIXED name - an app page is bytes loom did not build, so it can never name a hash -
    // and it is served RAW by `themeResponse()` until now: 12,058 bytes against the 2,702 the same sheet
    // minifies to, on every app page load, while the relay and the homepage already shipped the minified
    // form. Three origins, three byte counts, one stylesheet.
    //
    // It is NOT under `css`: that map is "the sheets a page LINKS", and the panel document's own link list is
    // built by walking it - a third entry there would put a `theme.<hash>.css` in the document as well.
    theme: await asset(await minifyStyle(THEME_CSS)),
    loom: await asset(await loomModule()),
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
  // THE SIZE TABLE, AND IT IS THE BUILD'S REPORT RATHER THAN A SUMMARY (card t20261109-053307-f3e2): every
  // artifact this build makes, its bytes, and the bytes a browser downloads after gzip. `String.length` was
  // the old measure, which is not what goes on the wire when a page's script is not ASCII.
  const rows: SizeRow[] = [];
  const row = async (artifact: string, text: string) => {
    rows.push({
      artifact,
      bytes: new TextEncoder().encode(text).length,
      gzip: await gzipBytes(text),
    });
  };
  for (const [name, sheet] of Object.entries(assets.css)) {
    await row("page css (" + name + ")", sheet.text);
  }
  for (const [kind, v] of Object.entries(assets.scripts)) {
    await row(kind + " script (release)", v.release.text);
    await row(kind + " script (dev)", v.dev.text);
  }
  await row("inline device (/pairing)", assets.inline.device.text);
  for (const [name, lib] of Object.entries(assets.libs)) await row("lib " + name, lib.asset.text);
  const json = renderJson(assets);
  await row("loombot/page_assets.json", json);
  console.log("page assets, built and minified:\n" + sizeTable(rows));
  // AND THE MINIFICATION IS ASSERTED HERE, so a build with the minifier off cannot write the artifact at
  // all. THE PROBES ARE LOCALS OF THE SOURCE (`shortfall`, `closedKey`, `queried`) because this tree KEEPS
  // top-level names on purpose; the markers are the names the pages depend on.
  // EACH SHEET PROVES ITSELF: the vocabulary must still carry the lane and the chip's name, and the shell must
  // still carry the grid it draws. A marker that only one file has would pass on the other's absence.
  assertMinified("page css (product)", assets.css.product.text, {
    probes: [],
    markers: ["--lane: 900px", ".block"],
    bytesPerLine: 2000,
  });
  assertMinified("page css (panel)", assets.css.panel.text, {
    probes: [],
    markers: ["#top", "#log", ".chipname"],
    bytesPerLine: 2000,
  });
  for (const [kind, v] of Object.entries(assets.scripts)) {
    for (const [which, a] of Object.entries(v)) {
      assertMinified(kind + " script (" + which + ")", a.text, {
        probes: [
          { source: "client/panel.js", identifier: "shortfall" },
          { source: "client/conversation.js", identifier: "closedKey" },
        ],
        markers: ["drawPanel", "refreshPanel"],
        bytesPerLine: 1000,
      });
    }
  }
  assertMinified("inline device (/pairing)", assets.inline.device.text, {
    probes: [{ source: "client/device.js", identifier: "queried" }],
    markers: ["loomDevice"],
  });
  // THE ONE ARTIFACT NOT IN THAT LIST, AND IT IS THE EXCEPTION THE CARD ASKS TO BE NAMED OUT LOUD:
  // `libs.katex` is not run through this minifier at all. It is minified upstream already, esbuild over it
  // measured 500 bytes off 273,144, and it would strip the line that names the version - the argument is
  // at the `libs:` line of `renderAssets` and in `loombot/web_katex_js.ts`. It is a PROBE HERE ANYWAY, in
  // the other direction: `assertMinified` is not called on it, so nothing in this build claims it was
  // minified by this build.
  // AND IT WRITES THE FILE, WHICH IT DID NOT UNTIL 2026-10-17.
  //
  // This is the artifact loombot SERVES, and the test that guards it says `loombot/page_assets.json is stale:
  // run `deno run -A tools/page_build.ts`` when it is. That instruction was WRONG: this block only printed,
  // so the file had been hand-written since it was last in step - git history has commits called 'page assets:
  // rebuilt after the merge' with nothing in the tree that could rebuild it. A refusal that names a command
  // which cannot do what it says is worse than no refusal: it costs the person who believes it a round of
  // 'I ran it and nothing changed', and then a hand-edit of a 700 KB machine-generated file.
  await Deno.writeTextFile(ARTIFACT_PATH, json);
}
