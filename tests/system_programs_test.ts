// THE PROGRAMS INSIDE THE SYSTEM LIBRARY, AND WHAT THEY NEED FROM THE HARNESS BESIDE THEM.
//
// `loom/library` holds MCP SERVERS an agent starts as a CHILD `deno run` - the file viewer, the task
// board, the app server. Everything else in the library is text, and text travels with the directory; a
// program has a MODULE GRAPH, and two of the files in these three graphs are not under `loom/library/`.
//
// That is the whole bug this exists for. `RUNTIME_FILES` (`tools/package.ts`) is the list of files a
// release carries, `loom/root.ts` said the servers "import nothing from the harness", and the claim had
// been false for two hops for weeks: `file-viewer/render.ts` imports `../../markdown/parse.js`,
// `building-a-loom-app/app_mcp.ts` imports `../../proctree.ts`. Nothing walked the graphs, so the omission
// was invisible - the checkout has every file, which is why every viewer and board test passed, and the
// first thing to notice was a user's launch dying with `Module not found` on a tarball.
//
// So the list is CHECKED AGAINST THE GRAPH rather than remembered. Add an import to a server and this
// fails until the file it reaches is carried by every door.
//
// ONLY VALUE EDGES COUNT, which is what makes the answer exact rather than conservative: `loom/shutdown.ts`
// is reached from `proctree.ts` through an `import type`, an edge erased before the module graph exists,
// and it genuinely is not needed to run - measured against an unpacked bundle with the other two files
// staged and no shutdown.ts beside them, all three servers start.
import { assert, assertEquals } from "@std/assert";
import { fromFileUrl, join, relative, SEPARATOR } from "@std/path";
import { moduleGraph } from "./module_graph.ts";
import { RUNTIME_FILES } from "../tools/package.ts";

const ROOT = fromFileUrl(new URL("../", import.meta.url)).replace(/\/$/, "");
const LIBRARY = "loom/library";

/** Every `*_mcp.ts` directly under a system entry: the programs, found rather than listed. */
async function servers(): Promise<string[]> {
  const found: string[] = [];
  for await (const entry of Deno.readDir(join(ROOT, LIBRARY))) {
    if (!entry.isDirectory) continue;
    for await (const file of Deno.readDir(join(ROOT, LIBRARY, entry.name))) {
      if (file.isFile && file.name.endsWith("_mcp.ts")) {
        found.push(LIBRARY + "/" + entry.name + "/" + file.name);
      }
    }
  }
  return found.sort();
}

Deno.test("system programs: every harness file they import is a RUNTIME_FILE", async () => {
  const list = await servers();
  // A count, not an equality: a fourth program is welcome, and this test must never be the reason not to
  // add one. What it would catch is the set quietly going EMPTY, which would make every assertion below
  // vacuous.
  assert(list.length >= 3, "found " + list.length + " system programs: " + list.join(", "));
  assert(
    RUNTIME_FILES.includes(LIBRARY),
    "RUNTIME_FILES no longer carries the library itself, so the programs inside it are not carried either",
  );

  const missing: string[] = [];
  for (const server of list) {
    const { loaded, dynamic } = await moduleGraph(join(ROOT, server));
    for (const specifier of [...loaded, ...dynamic]) {
      if (!specifier.startsWith("file://")) continue; // npm:/jsr: resolve from the cache, not from a door
      // A root-relative path with forward slashes, which is how RUNTIME_FILES spells every one of them.
      const path = relative(ROOT, fromFileUrl(specifier)).split(SEPARATOR).join("/");
      // The library's OWN files arrive with LIBRARY, every one of them, for every entry.
      if (path.startsWith(LIBRARY + "/")) continue;
      if (!RUNTIME_FILES.includes(path)) missing.push(server + " -> " + path);
    }
  }
  assertEquals(
    missing,
    [],
    "a system-library program imports files no door carries. Add each one to RUNTIME_FILES in tools/package.ts: " +
      "an unpacked bundle answers `Module not found` for it and a compiled artifact cannot read it at all.",
  );
});
