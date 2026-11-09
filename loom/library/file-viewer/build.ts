/**
 * BUILD THE PAGE THE MCP REGISTERS: `src/` + `vendor/` -> `assets/`.
 *
 *     cd loom/library/file-viewer && deno task build      (or: deno run -A build.ts)
 *
 * WHY THREE FOLDERS, AND WHAT EACH MAY HOLD. `src/` is HAND-WRITTEN: the shell (`index.html`), the page's
 * behaviour (`app.js`) and its CodeMirror half (`code.js`) — the comments live here and this is where a
 * change is made. `vendor/` is THIRD-PARTY BYTES BESIDE THE RECIPE THAT MADE THEM (`build.sh`, `entry.js`,
 * two lockfiles): `vendor/codemirror.js` is what `sh vendor/build.sh` wrote, and no step of this file edits
 * it. `assets/` is ONLY WHAT THIS FILE WRITES — nothing else, ever — because it is what `viewer_mcp.ts`
 * hands loombot (`PAGE_DIR`, and `--page`/`--dir` when a test asks for another directory), so what a
 * browser gets is exactly what a build produced, and a byte sitting there that no step makes is a byte
 * nobody can reproduce. A file this build does not produce is PRUNED and named, never left behind.
 *
 * ONE WRITER OF `assets/`, WHICH IS WHY `vendor/build.sh` WRITES `vendor/`. The vendored bundle is produced
 * by npm and esbuild from `vendor/package-lock.json` (a recipe that needs a network), and this build COPIES
 * it into `assets/` — so `deno task build` needs no network, runs in about a second, and a second run
 * rewrites every file with identical bytes: `git status` is clean, which is the proof that the committed
 * `assets/` IS the build's output and not a stale copy of it.
 *
 * WHY IT IS NOT BUNDLED, AND THIS IS A DECISION RATHER THAN AN OMISSION. `src/app.js` imports `./code.js`
 * DYNAMICALLY, only when a text file is shown, and `code.js` is what pulls the 735 KB CodeMirror bundle —
 * that laziness is the whole reason a PDF's page costs the app's own bytes rather than every byte the app
 * owns (`PAGE_LITE` in `viewer_mcp.ts`, and the PDF's room is `VIEWER_MAX_APP_BYTES` minus it). A
 * `bundle: true` pass decides for itself which module is reached first and inlines the rest, which is
 * exactly the property this page is built around. So each file is TRANSFORMED ON ITS OWN (`bundle: false`)
 * with every specifier left as written, and the module graph in `assets/` is the module graph in `src/` —
 * asserted below, because a build that quietly rewrote `./code.js` would still pass a size check.
 *
 * WHY `assets/` IS EXCLUDED FROM FMT AND LINT IN TWO `deno.json` FILES, MEASURED 2026-11-09 (and this is the
 * trap that cost an hour): **a deno config does not nest**, so the moment `loom/library/file-viewer/deno.json`
 * exists the repository's `fmt`/`lint` settings stop applying to this subtree — every `src/*.js` here went
 * red at the default 80 columns. And a `deno fmt`/`deno lint` run FROM THE TREE ROOT reads the ROOT config for
 * every path under it: with the exclusions only in this folder's config, that run reported the four
 * built/vendored files as unformatted and read 7,182 lint diagnostics out of the minified bytes. So the
 * exclusions are in BOTH files. Neither carries a comment saying so, because this repo's `deno.json` is
 * imported as a JSON MODULE (`loom/version.ts`, for the version) and a JSON module import does not accept the
 * comments the config loader does — which is why this paragraph is here instead.
 *
 * THE SIZE TABLE AND THE MINIFICATION ASSERTIONS ARE COPIED, NOT IMPORTED, from
 * `loom-hq/apps/shared/build_step.ts` (the shape all four of that repo's apps got on 2026-11-09). The
 * dependency runs one way in that tree — loom-hq depends on loom — so the module loom's own build
 * (`tools/page_build.ts`) could not be the module these apps use; what is shared is the SHAPE: a size table
 * of artifact/bytes/gzip, and a minification check built from three signatures instead of a size, because a
 * size passes by accident (a build that shipped half the code is small). If one side learns something the
 * other should, that is a change in both.
 */
import * as esbuild from "esbuild";
import { fromFileUrl, join } from "@std/path";

const enc = new TextEncoder();

/** The app's own directory, wherever this checkout is. */
const APP = fromFileUrl(new URL("./", import.meta.url)).replace(/\/$/, "");
/**
 * WHERE THE BUILT PAGE GOES, and the one directory this file is allowed to write. `--out` exists for the
 * browser rigs, which build into a scratch directory and serve that; the DEFAULT is the committed `assets/`.
 */
const OUT_ARG = Deno.args.includes("--out") ? Deno.args[Deno.args.indexOf("--out") + 1] : "";
if (Deno.args.includes("--out") && !OUT_ARG) throw new Error("--out needs a directory after it");
const OUT = OUT_ARG || join(APP, "assets");

// ── the size table, one row per artifact ────────────────────────────────────────────────────────────────

/** One row of a build's size table: what the artifact is, its bytes, and its gzip'd bytes. */
interface SizeRow {
  artifact: string;
  bytes: number;
  gzip: number;
  /** What the same artifact weighed BEFORE this step minified it, when the step built both. */
  before?: number;
  beforeGzip?: number;
  /** What the step did, in one word, so a row with no delta says why it has none. */
  how: string;
}

/** WHAT A BROWSER (or an upload) pays for these bytes: the text's UTF-8 length. */
function bytesOf(text: string): number {
  return enc.encode(text).length;
}

/** ...and what it pays after gzip, from the platform's own compressor. */
async function gzipBytes(text: string): Promise<number> {
  const gz = new Blob([enc.encode(text)]).stream().pipeThrough(new CompressionStream("gzip"));
  return (await new Response(gz).arrayBuffer()).byteLength;
}

/** THE TABLE, ALIGNED, ONE ROW PER ARTIFACT. A row that has a `before` prints the delta it bought. */
function sizeTable(rows: SizeRow[]): string {
  const thousands = (n: number) => String(n).replace(/\B(?=(\d{3})+$)/g, ",");
  const cells = rows.map((r) => ({
    artifact: r.artifact,
    how: r.how,
    bytes: thousands(r.bytes),
    gzip: thousands(r.gzip),
    before: r.before === undefined ? "" : thousands(r.before),
    beforeGzip: r.beforeGzip === undefined ? "" : thousands(r.beforeGzip),
    delta: r.before === undefined || r.before === 0 ? "" : (r.bytes < r.before ? "-" : "+") +
      (100 * Math.abs(r.before - r.bytes) / r.before).toFixed(1) +
      "%",
  }));
  const width = (k: "artifact" | "how" | "bytes" | "gzip" | "before" | "beforeGzip" | "delta") =>
    Math.max(...cells.map((c) => c[k].length));
  const w = {
    artifact: width("artifact"),
    how: width("how"),
    bytes: width("bytes"),
    gzip: width("gzip"),
    before: width("before"),
    beforeGzip: width("beforeGzip"),
    delta: width("delta"),
  };
  return cells.map((c) =>
    "  " + c.artifact.padEnd(w.artifact) + "  " + c.how.padEnd(w.how) + "  " +
    c.bytes.padStart(w.bytes) +
    " bytes  " + c.gzip.padStart(w.gzip) + " gzip" +
    (c.before === "" ? "" : "   (was " + c.before.padStart(w.before) + " bytes / " +
      c.beforeGzip.padStart(w.beforeGzip) + " gzip, " + c.delta.padStart(w.delta) + ")")
  ).join("\n");
}

// ── a minified artifact, asserted rather than assumed ───────────────────────────────────────────────────

/**
 * THREE SIGNATURES, ALL OF WHICH HAVE TO HOLD (copied from `build_step.ts`, see the header):
 *
 *   1. A PROBE IS GONE. A `probe` names a binding the SOURCE declares, and a minifier renames it — so that
 *      name in the artifact means the minifier did not run over it. The probe is checked against the SOURCE
 *      FIRST: a check whose evidence quietly expired (the binding was renamed in the source, so the probe
 *      holds nothing) FAILS here instead of passing forever.
 *   2. A MARKER IS THERE. Something the artifact must still carry — asserted present, so an empty artifact
 *      cannot satisfy signature 1 by holding no bytes at all.
 *   3. THE SHAPE. bytes per line. An artifact laid out one statement per line is not minified whatever its
 *      name says.
 *
 * AND A FOURTH WHEN THE STEP BUILT BOTH: `unminified` is the same source through the same transformer with
 * `minify: false`, so the relation is "the flag reached the bundler" rather than "the file is small".
 */
interface MinifySignature {
  probes: { source: string; identifier: string }[];
  markers: string[];
  bytesPerLine?: number;
  unminified?: string;
}

function assertMinified(label: string, text: string, sig: MinifySignature): void {
  const floor = sig.bytesPerLine ?? 300;
  for (const probe of sig.probes) {
    const word = new RegExp("\\b" + probe.identifier + "\\b");
    if (!word.test(probe.source)) {
      throw new Error(
        label + ": the minification probe `" + probe.identifier +
          "` is no longer declared in the source, " +
          "so this check holds nothing. Name a binding that is still there - this assertion is not " +
          "allowed to pass on expired evidence.",
      );
    }
    if (word.test(text)) {
      throw new Error(
        label + ": `" + probe.identifier +
          "` survived from the source into the artifact, so the minifier " +
          "did not rename a binding: these bytes are NOT minified",
      );
    }
  }
  for (const marker of sig.markers) {
    if (!text.includes(marker)) {
      throw new Error(
        label + ": the artifact does not contain `" + marker +
          "`, which it must carry - so what was " +
          "measured is not this artifact, or it lost a byte it cannot lose",
      );
    }
  }
  const lines = text.split("\n").length;
  const perLine = bytesOf(text) / lines;
  if (perLine < floor) {
    throw new Error(
      label + ": " + Math.round(perLine) + " bytes per line over " + lines +
        " lines, below the floor of " +
        floor + " - the shape of an unminified artifact (one statement per line)",
    );
  }
  if (sig.unminified !== undefined && bytesOf(text) >= bytesOf(sig.unminified)) {
    throw new Error(
      label + ": the build with the minifier ON is not smaller than the same build with it OFF (" +
        bytesOf(text) + " vs " + bytesOf(sig.unminified) +
        " bytes), so whatever this step measured, the " +
        "flag did not reach the transformer",
    );
  }
}

// ── the steps ──────────────────────────────────────────────────────────────────────────────────────────

/**
 * ONE MODULE, MINIFIED IN PLACE OF ITSELF: `bundle: false`, `format: "esm"`, and therefore every `import`
 * specifier byte for byte as the source wrote it. Not `sourcemap`: a page served out of loombot's own
 * origin has no upload step for one, and 22 KB of map beside a 22 KB artifact is a cost nobody reads.
 */
async function minifyJs(source: string, minify: boolean): Promise<string> {
  const out = await esbuild.transform(source, {
    loader: "js",
    format: "esm",
    minify,
    legalComments: "none",
  });
  return out.code;
}

/**
 * THE HTML IS COPIED, NOT MINIFIED, AND THE NUMBER SAYS WHY. `src/index.html` is 32,882 B of which about
 * a third is comments and about half is the page's CSS. A minifier for it would be a hand-written HTML
 * parser (esbuild does not read HTML) standing between a 33 KB document and the four CSS/size gates that
 * assert this page's rules by selector, and what it would buy is 8 KB — 0.9% of the 827 KB page, against a
 * 752 KB bundle that is already minified. The comments it would strip are the ones a reader needs in
 * `src/` and nobody needs in a served byte; the ROWS below report the copy as a copy rather than as a
 * saving that was not made.
 */

type Produced = { name: string; text: string; row: SizeRow };

async function main(): Promise<void> {
  const src = {
    html: await Deno.readTextFile(join(APP, "src/index.html")),
    app: await Deno.readTextFile(join(APP, "src/app.js")),
    code: await Deno.readTextFile(join(APP, "src/code.js")),
    bundle: await Deno.readTextFile(join(APP, "vendor/codemirror.js")),
    licence: await Deno.readTextFile(join(APP, "vendor/codemirror.LICENSE.txt")),
  };

  // ── app.js: the page's behaviour, minified ────────────────────────────────────────────────────────────
  const appMin = await minifyJs(src.app, true);
  assertMinified("assets/app.js", appMin, {
    // `whereOf` and `draftKey` are LOCALS: the minifier renames a local binding, so either name in the
    // artifact means the minifier never ran. A frame FIELD would be the wrong probe (`display` survives as
    // `d.display`, measured on this very source) - a name the output keeps proves nothing.
    probes: [
      { source: src.app, identifier: "whereOf" },
      { source: src.app, identifier: "draftKey" },
    ],
    // `__event` is the one POST this page makes and `code.js` is the specifier of its dynamic import:
    // both must survive minification, and the specifier surviving is how this build says it did NOT
    // rewrite the module graph.
    markers: ["__event", "code.js"],
    bytesPerLine: 1000,
    unminified: await minifyJs(src.app, false),
  });
  if (!appMin.includes("./code.js")) {
    throw new Error("assets/app.js lost `./code.js`: the page's one dynamic import was rewritten");
  }

  // ── code.js: the CodeMirror half, minified ────────────────────────────────────────────────────────────
  const codeMin = await minifyJs(src.code, true);
  assertMinified("assets/code.js", codeMin, {
    probes: [
      { source: src.code, identifier: "langFor" },
      { source: src.code, identifier: "modeExt" },
    ],
    // The bundle's own specifier, for the reason above: this module is where the 735 KB is reached from.
    markers: ["./codemirror.js"],
    bytesPerLine: 1000,
    unminified: await minifyJs(src.code, false),
  });

  // ── the three copies ──────────────────────────────────────────────────────────────────────────────────
  if (!src.html.includes('src="app.js"')) {
    throw new Error(
      "src/index.html does not load `app.js`: the shell names the artifact it runs, and this build is " +
        "about to copy it to a directory where that name is the only pointer",
    );
  }
  // THE VENDORED BUNDLE MUST STILL BE THE MINIFIED ONE. It is copied rather than re-minified (below), so
  // nothing about these bytes changes here - and a rebuilt `vendor/codemirror.js` that came out unminified
  // from `build.sh` (a lost `--minify`) would otherwise sail through as "the bundle, 735 KB, unchanged".
  assertMinified("assets/codemirror.js", src.bundle, {
    probes: [],
    markers: ["CodeMirror 6, VENDORED"],
    bytesPerLine: 300,
  });

  const produced: Produced[] = [
    await row("app.js", appMin, { before: src.app, how: "minified" }),
    await row("code.js", codeMin, { before: src.code, how: "minified" }),
    await row("index.html", src.html, { before: undefined, how: "copied" }),
    await row("codemirror.js", src.bundle, { before: undefined, how: "copied" }),
    await row("codemirror.LICENSE.txt", src.licence, { before: undefined, how: "copied" }),
  ];

  // ── write `assets/`, prune what this build does not produce, and say which is which ───────────────────
  await Deno.mkdir(OUT, { recursive: true });
  const wrote: string[] = [];
  const same: string[] = [];
  for (const p of produced) {
    const target = join(OUT, p.name);
    const old = await Deno.readTextFile(target).catch(() => null);
    if (old === p.text) {
      same.push(p.name);
      continue;
    }
    await Deno.writeTextFile(target, p.text);
    wrote.push(p.name);
  }
  const pruned: string[] = [];
  for await (const e of Deno.readDir(OUT)) {
    if (produced.some((p) => p.name === e.name)) continue;
    await Deno.remove(join(OUT, e.name), { recursive: true });
    pruned.push(e.name);
  }

  // ── the table, and what this run did to the directory ────────────────────────────────────────────────
  const total = produced.reduce((n, p) => n + p.row.bytes, 0);
  const totalGzip = produced.reduce((n, p) => n + p.row.gzip, 0);
  const before = produced.reduce((n, p) => n + (p.row.before ?? p.row.bytes), 0);
  const beforeGzip = produced.reduce((n, p) => n + (p.row.beforeGzip ?? p.row.gzip), 0);
  const lite = produced.filter((p) => p.name !== "codemirror.js");
  const liteBytes = lite.reduce((n, p) => n + p.row.bytes, 0);
  const liteBefore = lite.reduce((n, p) => n + (p.row.before ?? p.row.bytes), 0);
  console.log(
    "\n" + sizeTable(produced.map((p) => p.row)) + "\n\n" +
      "  the page, everything in " + OUT + ":  " + total + " bytes (" + totalGzip + " gzip), was " +
      before + " (" + beforeGzip + " gzip)\n" +
      "  without the bundle (the page a PDF or an image is registered in):  " + liteBytes +
      " bytes, was " +
      liteBefore + "\n",
  );
  console.log(
    "  wrote " + wrote.length + " of " + produced.length + " (" + (wrote.join(", ") || "none") +
      ")" +
      (same.length ? "; unchanged: " + same.join(", ") : "") +
      (pruned.length ? "; PRUNED (this build does not make it): " + pruned.join(", ") : ""),
  );
  if (!wrote.length && !pruned.length) {
    console.log(
      "  a second build of the same source writes nothing: assets/ IS this build's output",
    );
  }
}

/** One artifact's text and its row, with the gzip of both the text and what it weighed before. */
async function row(
  name: string,
  text: string,
  opts: { before?: string; how: string },
): Promise<Produced> {
  return {
    name,
    text,
    row: {
      artifact: name,
      how: opts.how,
      bytes: bytesOf(text),
      gzip: await gzipBytes(text),
      before: opts.before === undefined ? undefined : bytesOf(opts.before),
      beforeGzip: opts.before === undefined ? undefined : await gzipBytes(opts.before),
    },
  };
}

if (import.meta.main) await main();
