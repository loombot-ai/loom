import { fromFileUrl } from "@std/path";

// THE ONE ROOT every runtime FILE lookup derives from.
//
// Some of what loom reads is not a module the graph imports: the system library, the repl child's
// source, the markdown parser's text (inlined into the pages), the compactor's instruction, the phone
// page's bundle. A path relative to the looking module's OWN URL is right only while that module sits
// where it does in the checkout. A bundle puts every module in ONE file, where all of those URLs are the
// bundle's own, so such lookups would move with the bundle and find nothing: the artifact would answer
// `--version` with an empty library.
//
// This module is the only place that knows where the tree is. Two layouts, told apart by where this
// file is when it runs:
//
//   SOURCE   <root>/loom/root.ts          the root is the parent of this file's directory.
//   BUNDLE   <root>/<name>.js             `deno bundle` rewrites `import.meta.url` to the bundle's own
//                                         URL, so the root is the bundle's directory.
//
// Either way a file is named by its path from the root (`loom/library/`, `loom/markdown/parse.js`), and
// `tools/package.ts` stages those same paths beside the bundle, so a lookup resolves the same file in
// both. The test is the file's NAME, not a probe of the disk: a probe would let a stray `loom/` directory
// next to a bundle change which tree a binary reads.
//
// THE PROGRAMS UNDER `loom/library/` ARE NOT A SPECIAL CASE, and this comment used to say they were. It
// claimed the MCP servers an agent starts with `deno run` "import nothing from the harness", each
// "copyable as a unit with its page files beside it". False by two hops, and unmeasured for as long as it
// said so: `file-viewer/render.ts` imports `../../markdown/parse.js` and `building-a-loom-app/app_mcp.ts`
// imports `../../proctree.ts`. A program that runs as a CHILD process resolves those against the path it
// is on, in a checkout or a bundle - which is why every test passed from the checkout - so what it needs
// is for the files to be THERE, which is `RUNTIME_FILES` in `tools/package.ts` and, under a compiled
// artifact, `./system_library.ts` writing the tree where a child can read it.

/** Is this running as a bundle (one file, in the root) rather than from the checkout's sources? */
export const BUNDLED: boolean = !import.meta.url.endsWith("/loom/root.ts");

/** The root directory as a URL ending in a slash. */
export const ROOT_URL: URL = new URL(BUNDLED ? "./" : "../", import.meta.url);

/** A file or directory under the root, as a URL. A trailing slash on `rel` is kept. */
export function rootUrl(rel: string): URL {
  return new URL(rel, ROOT_URL);
}

/** The same, as a filesystem path. A directory keeps its trailing slash. */
export function rootPath(rel: string): string {
  return fromFileUrl(rootUrl(rel));
}
