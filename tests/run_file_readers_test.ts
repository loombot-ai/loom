// A GUARD FOR THE NEXT READER: a run file opened by its PLAIN NAME is a reader that forgot `.gz`.
//
// A session's run keeps a finished file gzipped (`loom/run_gzip.ts`): `trace/trace.jsonl` becomes
// `trace.jsonl.gz`, and so do the archives (`history-<n>.jsonl`, `quarantined-<n>.jsonl`), `usage.jsonl`
// and a process's `stdout`/`stderr`. Every reader opens either form through `readRunFile`/`readRunText`
// (`read()`, `search` and the file viewer through their own either-form paths). A reader that calls
// `Deno.readTextFile(join(dir, "trace", TRACE_FILE))` works on a live run and finds NOTHING on a finished one
// - and no test catches it, because the tests read run files through `tests/fixtures/run_text.ts`, which
// opens the `.gz` transparently. So this scans the production sources (loom/, loombot/, tools/, client/)
// for a raw read whose path names a run file, and fails on one that is neither a WRITER (an open with
// write/append/create) nor on the allow-list below with its reason.
//
// What it sees: the call's own argument text, and - when the path is one identifier - that identifier's
// `const`/`let` initializer in the same file. A path built further away is out of its sight; this guards
// the shape a reader is written in, not every possible one.
import { assert, assertEquals } from "@std/assert";
import { walk } from "@std/fs";
import { fromFileUrl, relative } from "@std/path";

const REPO = fromFileUrl(new URL("..", import.meta.url));
const ROOTS = ["loom", "loombot", "tools", "client"];

/** A raw read: Deno's own, and node:fs's. `run_gzip.ts` `readRunFile` is the reader to use instead. */
const RAW_READ =
  /(?:\bDeno\.(?:readTextFileSync|readTextFile|readFileSync|readFile|openSync|open)|\b(?:readFileSync|createReadStream))\s*\(/g;

/** A path that names a run file (`loom/layout.ts` `AGENT_FILES`, the ones `run_gzip.ts` compresses). */
const RUN_FILE =
  /\bTRACE_FILE\b|\bUSAGE_FILE\b|trace\.jsonl|usage\.jsonl|history-|quarantined-|["'`/](?:stdout|stderr)["'`]/;

/** An open that WRITES: a writer creates the plain file, which is what the reader rule is about. */
const WRITER = /\b(?:write|append|create|createNew|truncate)\s*:\s*true\b/;

/**
 * THE ALLOW-LIST: `<file>` and a piece of the call's text, with why a plain-name open is right there.
 * Keyed by the call, not the file, so a NEW raw read in one of these files is still caught.
 */
const ALLOWED: { file: string; call: string; why: string }[] = [
  {
    file: "tools/sessreview/trace_turn_cost.ts",
    call: '"/whole/trace/trace.jsonl"',
    why:
      "a TraceFile this tool wrote into its own temp dir a moment ago - not a run folder, never gzipped",
  },
  {
    file: "loom/runtime_check.ts",
    call: "Deno.readTextFile(file)",
    why:
      "the stderr of a repl this check spawned into its own Deno.makeTempDir - not a run folder, never gzipped",
  },
  {
    file: "loom/run_gzip.ts",
    call: "", // the WHOLE file: it is the one module whose job is to open both forms
    why: "THE reader: readRunFile, the compressor and the leftover check open both forms by design",
  },
];

/** The text from `open` (an index just past a `(`) to its matching `)`. */
function argsAt(src: string, open: number): string {
  let depth = 1;
  for (let i = open; i < src.length; i++) {
    const c = src[i];
    if (c === "(") depth++;
    else if (c === ")" && --depth === 0) return src.slice(open, i);
  }
  return src.slice(open);
}

/** The initializer of `const|let|var <id> =` in `src`, each one found (to its `;` or 400 chars). */
function initializersOf(src: string, id: string): string[] {
  const re = new RegExp(`\\b(?:const|let|var)\\s+${id.replace(/\$/g, "\\$")}\\b[^=;]*=`, "g");
  const out: string[] = [];
  for (const m of src.matchAll(re)) {
    const from = m.index! + m[0].length;
    const end = src.indexOf(";", from);
    out.push(src.slice(from, end === -1 ? from + 400 : Math.min(end, from + 400)));
  }
  return out;
}

/** Every raw read in `src` whose path names a run file and is not a writer: `{ line, call }` each. */
export function plainRunFileReads(src: string): { line: number; call: string }[] {
  const out: { line: number; call: string }[] = [];
  for (const m of src.matchAll(RAW_READ)) {
    const args = argsAt(src, m.index! + m[0].length);
    if (WRITER.test(args)) continue;
    const first = args.match(/^\s*([A-Za-z_$][\w$]*)\s*(?:,|$)/);
    const seen = [args, ...(first ? initializersOf(src, first[1]) : [])];
    if (!seen.some((t) => RUN_FILE.test(t))) continue;
    const line = src.slice(0, m.index).split("\n").length;
    out.push({ line, call: (m[0] + args + ")").replace(/\s+/g, " ").slice(0, 200) });
  }
  return out;
}

Deno.test("run files: the scanner sees a plain-name reader, directly and through one variable, and passes a writer", () => {
  const bad = [
    'const t = await Deno.readTextFile(join(dir, "trace", TRACE_FILE));',
    'const u = Deno.readFileSync(join(agent, "trace", "usage.jsonl"));',
    'const p = join(dir, "repl", name, "stdout");\nconst text = await Deno.readTextFile(p);',
    "const a = join(trace, `history-${n}.jsonl`);\nconst f = await Deno.open(a, { read: true });",
    'import { readFileSync } from "node:fs";\nreadFileSync(join(d, "stderr"), "utf8");',
  ];
  for (const s of bad) assertEquals(plainRunFileReads(s).length, 1, s);
  const good = [
    'const t = await readRunText(join(dir, "trace", TRACE_FILE));',
    "const f = await Deno.open(join(dir, TRACE_FILE), { write: true, create: true });",
    'const f = await Deno.open(path, { append: true, create: true }); const path = join(d, "stdout");',
    'const h = await Deno.readTextFile(join(run, "root", "log", "handoff.log"));',
    'const cfg = await Deno.readTextFile(join(dir, "deno.json"));',
  ];
  for (const s of good) assertEquals(plainRunFileReads(s), [], s);
});

Deno.test("run files: no production code opens a run file by its plain name - it reads through readRunFile, which opens the .gz too", async () => {
  const found: string[] = [];
  let files = 0;
  for (const root of ROOTS) {
    for await (
      const e of walk(REPO + root, {
        exts: [".ts", ".tsx", ".js", ".mjs"],
        skip: [/node_modules/, /_test\.ts$/, /\.min\./, /[/\\]dist[/\\]/, /build\.js$/],
      })
    ) {
      if (!e.isFile) continue;
      files++;
      const rel = relative(REPO, e.path);
      const src = await Deno.readTextFile(e.path);
      for (const hit of plainRunFileReads(src)) {
        if (ALLOWED.some((a) => a.file === rel && hit.call.includes(a.call))) continue;
        found.push(`${rel}:${hit.line}  ${hit.call}`);
      }
    }
  }
  assert(files > 100, `scanned ${files} files - the roots moved?`);
  assertEquals(
    found,
    [],
    "a run file opened by its plain name finds nothing once the run is finished and the file is gzipped: " +
      "read it with loom/run_gzip.ts readRunFile/readRunText (or add it to ALLOWED with the reason)",
  );
});

Deno.test("run files: every ALLOWED entry still matches a call - a stale exemption is removed, not kept", async () => {
  for (const a of ALLOWED) {
    const src = await Deno.readTextFile(REPO + a.file);
    assert(a.why.length > 20, a.file);
    if (a.call) assert(src.includes(a.call), `${a.file} no longer holds ${a.call}`);
  }
});
