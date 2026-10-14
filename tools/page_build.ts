// HOW A PAGE'S SCRIPT AND STYLE GET FROM THE TYPESCRIPT THAT AUTHORS THEM TO THE FILES loomd SERVES.
//
//     deno run -A tools/page_build.ts
//
// Each page is a TypeScript module that returns a string (`loomd/web_page_html.ts`, `home_page.ts`,
// `settings_page.ts`). This renders those documents, cuts the one script and the one style out of each
// (`splitDocument`), minifies them with esbuild, and writes `loomd/page_assets.json`: the committed artifact
// `loomd/page_assets.ts` serves. `tests/loomd_page_assets_test.ts` runs `renderAssets` again and
// byte-compares, so a page edited without rebuilding is a failing test.
//
// LIVES IN tools/, NOT loomd/, because esbuild is a BUILD_ONLY import (`tools/package.ts`): nothing under
// `loom/`, `loomd/` or `relay/` may import it, and the shipped tree is asserted free of it.
//
// WHAT THE MINIFIER MAY AND MAY NOT DO. It drops comments and whitespace, shortens local names and folds
// syntax. No `format` is given, and with none a page's TOP-LEVEL names survive (`tests/loomd_page_assets_test.ts`
// asserts three of them): a test that runs a script and calls `drawPanel` by name, and a person reading a
// stack trace, are better served by names that are still there. Renaming them with `format: "esm"` was
// measured to take the session script from 70,781 to 63,094 bytes, which is not worth the names.
import * as esbuild from "esbuild";
import { PAGE } from "../loomd/web_page_html.ts";
import { homePage } from "../loomd/home_page.ts";
import { settingsPage } from "../loomd/settings_page.ts";
import { stripDevOnly, withoutBootLines } from "../loomd/page_boot.ts";
// THE ONE LIBRARY A PAGE LOADS BESIDE ITS OWN SCRIPT, built into the artifact as a file of its own: it is
// read here (this module is the only build-time half) and served by `loomd/page_assets.ts`, which says
// which page loads it. Carried VERBATIM -- see `KATEX_JS` in that module for why.
import { KATEX_JS, KATEX_PATH } from "../loomd/web_katex_js.ts";
// THE ACCOUNT LINE'S HOLE, so the sketch carries a place for it rather than a guess: the state of a
// machine's account is a request fact and the server writes it in (`page_assets.ts` `servedPage`).
import { ACCOUNT_SLOT } from "../loomd/account_line.ts";
import {
  type Asset,
  type PageAssets,
  type PageKind,
  type Skeleton,
  WORKDIR_SLOT,
} from "../loomd/page_assets.ts";

/** Where the artifact is written, relative to the repo root. */
export const ARTIFACT_PATH = new URL("../loomd/page_assets.json", import.meta.url);

/** A page as authored, by the kind the server asks for. The home page's directory is a request value. */
function documents(): Record<PageKind, string> {
  return { session: PAGE, home: homePage(WORKDIR_SLOT, ACCOUNT_SLOT), settings: settingsPage() };
}

/** A document cut at its one style and its one script; the pieces are what lies between. */
export interface SplitDocument {
  head: string;
  style: string;
  between: string;
  /** The script's opening tag, attributes and all: `<script>` or `<script type="module">`. */
  open: string;
  script: string;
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
 * The markup the daemon carries for a page. A dev-only region in the MARKUP would need a cut per request,
 * which the daemon no longer has the text to make, so one is refused here.
 */
function skeleton(parts: SplitDocument, kind: string): Skeleton {
  const markup = parts.head + parts.between + parts.tail;
  if (stripDevOnly(markup) !== markup) {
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

async function minifyScript(source: string, name: string): Promise<string> {
  const out = await esbuild.transform(source, {
    loader: "js",
    minify: true,
    legalComments: "none",
    charset: "utf8",
    sourcefile: name,
  });
  // The bytes go into a script element, and either of these would end or reinterpret it. esbuild escapes
  // the first in strings it knows about; this is the check that it did, on the output.
  if (/<\/script|<!--/i.test(out.code)) {
    throw new Error(
      name + ": the minified script contains a script terminator or a comment opener",
    );
  }
  return out.code;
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
    pages[kind] = skeleton(parts, kind);
    const source = withoutBootLines(parts.script);
    scripts[kind] = {
      dev: await asset(await minifyScript(source, kind + ".js")),
      release: await asset(await minifyScript(stripDevOnly(source), kind + ".js")),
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
  const sizes = Object.entries(assets.scripts).map(([kind, v]) =>
    kind + " " + v.release.text.length + "/" + v.dev.text.length
  );
  const libs = Object.entries(assets.libs).map(([name, l]) => name + " " + l.asset.text.length);
  console.log(
    "loomd/page_assets.json: css " + assets.css.text.length + ", js (release/dev) " +
      sizes.join(", ") + ", libs " + libs.join(", "),
  );
}
