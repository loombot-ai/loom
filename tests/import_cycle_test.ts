// THE VALUE-IMPORT GRAPH OF `loom/` MUST BE ACYCLIC.
//
// WHY (2026-10-15, Xiaohu: the COMPILED `loom` printed NOTHING in a terminal, while `--doctor`, task mode
// and `loombot` were all fine). `loom/cli/tui.tsx` imported `dim`/`paint`/`spaced` from `./mod.ts`, and
// `mod.ts` re-exports `chat` from `./tui.tsx` -- a cycle in VALUE imports. A source run is unharmed: the
// Deno loader resolves it, which is why every run in this repo was fine. A release binary hangs forever at
// that module's instantiation and emits not one byte, because the bundler resolves the cycle differently:
//
//   measured, same pty harness, same binary lineage:  85 bytes before  ->  395 bytes after
//   (the source run emits 397, and both print "started a new conversation" and the frame)
//
// WHAT DOES NOT COUNT. An `import type` is erased before the module graph exists, so it cannot hang
// anything: with type-only edges included this repo has two cycles (blocks<->worker, doctor<->repl); with
// them excluded -- the runtime graph, which is the one that can hang -- it has NONE. So this asserts the
// strong thing: no value-edge cycle anywhere under loom/, no pinned exceptions.
//
// The walk is static: it reads specifiers and resolves them the way the loader does (.ts, .tsx, /mod.ts,
// /index.ts). A cycle introduced through a dynamic `import()` is NOT seen here -- that is a different
// mechanism and a different test's job.
import { dirname, join, relative } from "@std/path";

/** Every `.ts`/`.tsx` under `loom/`, except the tests, which are not part of the shipped graph. */
async function sources(root: string): Promise<string[]> {
  const found: string[] = [];
  for await (const entry of walk(root)) {
    if (!entry.isFile) continue;
    if (!/\.tsx?$/.test(entry.name)) continue;
    if (entry.name.endsWith("_test.ts")) continue;
    found.push(entry.path);
  }
  return found;
}

async function* walk(dir: string): AsyncGenerator<{ path: string; name: string; isFile: boolean }> {
  for await (const e of Deno.readDir(dir)) {
    const p = join(dir, e.name);
    if (e.isDirectory) {
      if (e.name === "node_modules") continue;
      yield* walk(p);
    } else {
      yield { path: p, name: e.name, isFile: true };
    }
  }
}

const FROM = /(?:^|\n)[ \t]*(?:import|export)\s+(?!type\b)[^;\n]*?from\s+['"](\.[^'"]+)['"]/g;
const BARE = /(?:^|\n)[ \t]*import\s+['"](\.[^'"]+)['"]/g;

/** The relative specifiers this file imports FOR VALUE, resolved to a file in the set (or dropped). */
function edgesOf(file: string, src: string, known: Set<string>): string[] {
  const out: string[] = [];
  for (const re of [FROM, BARE]) {
    re.lastIndex = 0;
    for (const m of src.matchAll(re)) {
      const target = resolveSpecifier(file, m[1], known);
      if (target && target !== file) out.push(target);
    }
  }
  return out;
}

function resolveSpecifier(from: string, spec: string, known: Set<string>): string | undefined {
  const base = join(dirname(from), spec);
  const candidates = [
    base,
    base + ".ts",
    base + ".tsx",
    join(base, "mod.ts"),
    join(base, "index.ts"),
  ];
  for (const c of candidates) if (known.has(c)) return c;
  return undefined;
}

/** The cycle as a readable path, or undefined. Depth-first with the path on the stack. */
function findCycle(from: string, adj: Map<string, string[]>): string[] | undefined {
  const state = new Map<string, number>(); // 1 = on the path, 2 = settled
  const path: string[] = [];
  const visit = (node: string): string[] | undefined => {
    state.set(node, 1);
    path.push(node);
    for (const next of adj.get(node) ?? []) {
      const seen = state.get(next);
      if (seen === 1) return path.slice(path.indexOf(next)).concat(next);
      if (seen === undefined) {
        const found = visit(next);
        if (found) return found;
      }
    }
    path.pop();
    state.set(node, 2);
    return undefined;
  };
  return visit(from);
}

Deno.test("loom: the value-import graph has no cycle (a compiled binary hangs on one)", async () => {
  const root = new URL("../loom/", import.meta.url).pathname;
  const files = await sources(root.replace(/\/$/, ""));
  assert(files.length > 50, "the walk found only " + files.length + " files under loom/");
  const known = new Set(files);
  const adj = new Map<string, string[]>();
  for (const f of files) adj.set(f, edgesOf(f, await Deno.readTextFile(f), known));
  const cycles: string[] = [];
  for (const f of files) {
    const c = findCycle(f, adj);
    if (c) {
      const names = c.map((p) => relative(root, p));
      const key = names.slice(0, -1).sort().join(" | ");
      if (!cycles.some((x) => x.includes(key))) cycles.push(names.join("\n      -> "));
    }
  }
  assertEquals(
    cycles,
    [],
    "a VALUE-import cycle is fatal in a compiled binary (it hangs at module instantiation and prints" +
      " nothing), even though a source run is fine. Found:\n    " + cycles.join("\n    "),
  );
});

import { assert, assertEquals } from "@std/assert";
