// search() — the verb (loom/search.ts). Unit tests ported from the measured prototype (exp/search-measure,
// tools/libmeasure/search_verb_test.ts) plus the two fixes the measurement asked for: listing and matching
// STREAM, so a search that hits its budget returns what it found; and a string that looks like grep syntax
// and matches nothing comes back with a hint. Entries are recognised by FILE (SKILL.md/MEMORY.md with front
// matter), wherever they live; `in` takes paths.
//   deno test -A tests/search_test.ts < /dev/null
import { assert, assertEquals, assertRejects, assertStringIncludes } from "@std/assert";
import { join } from "@std/path";
import { grepHint, makeSearch } from "../loom/search.ts";

async function fixture(): Promise<string> {
  const d = await Deno.realPath(await Deno.makeTempDir({ prefix: "searchfx-" }));
  const w = async (p: string, s: string | Uint8Array) => {
    await Deno.mkdir(join(d, p, ".."), { recursive: true });
    typeof s === "string"
      ? await Deno.writeTextFile(join(d, p), s)
      : await Deno.writeFile(join(d, p), s);
  };
  await w(
    "src/cache.ts",
    "// uses\nimport { cachePositions } from './points.ts';\nconst at = cachePositions(3);\n",
  );
  await w(
    "src/points.ts",
    "export function cachePositions(count: number): number[] {\n  return [count];\n}\n// CachePositions in a comment\n",
  );
  await w(
    "src/retry.ts",
    "// retry when overloaded\nif (status === 529) retry();\nconst retryAfter = 1;\n",
  );
  await w("src/other.ts", "// retry once\nretry();\nretry();\nretry();\n");
  await w("src/x_test.ts", "Deno.test('x', () => {});\n");
  await w("x_test.ts", "top level test\n");
  await w("gen/big.ts", "cachePositions\n".repeat(80_000)); // > 1 MB
  await w("bin.dat", new Uint8Array([0, 1, 2, ...new TextEncoder().encode("cachePositions")]));
  await w("ignored/skip.ts", "cachePositions\n");
  await w(".gitignore", "ignored/\n*.log\n");
  await w("a.log", "cachePositions\n");
  await w(".git/HEAD", "cachePositions\n");
  await w(".loom/sessions/s/trace.jsonl", "cachePositions\n");
  // Entries in a library root, and one NOT under any root: an entry is its FILE, wherever it lives.
  await w(
    ".loom/library/stream-silences/MEMORY.md",
    "---\nname: stream-silences\ndescription: A Bedrock stream that goes silent mid-turn\n---\n# Silent streams\nbody text about stall\n",
  );
  await w(
    ".loom/library/pdf-plugins/SKILL.md",
    "---\nname: pdf-plugins\ndescription: A sandboxed iframe will not load the PDF plugin\n---\n# PDF\nmentions stream once\n",
  );
  await w(
    "docs/elsewhere/MEMORY.md",
    "---\nname: stray-entry\ndescription: an entry outside any library root, about a stream\n---\nbody\n",
  );
  // Named like an entry but no front matter: an ordinary markdown file, searched by line.
  await w("docs/plain/SKILL.md", "# Notes\nthe stream stalls here\n");
  return d;
}

/**
 * Run `f` against the temp dir `d`. The directory is HANDED TO THE VERB — `makeSearch`'s second argument —
 * rather than installed by moving the process cwd: that cwd is process-wide, and `deno test --parallel` is
 * ONE process with one isolate per FILE, so while a chdir window was open every sibling file's `Deno.cwd()`
 * was THIS file's temp dir — which is deleted when the test ends. Measured before the change: a probe file
 * running beside this one saw 14 foreign cwds, every one of them a searchfx-/searchlist-/searchbudget- dir.
 */
const inDir = <T>(
  d: string,
  f: (search: ReturnType<typeof makeSearch>) => Promise<T>,
): Promise<T> => f(makeSearch(Date.now, () => d));

Deno.test("literal: smart-case, line numbers, totals; skips .git, .loom/sessions, .gitignore, binary, >1 MB", async () => {
  const d = await fixture();
  const r = await inDir(d, (search) => search("cachePositions"));
  // Case-SENSITIVE (it has a capital): the comment's "CachePositions" is not a hit.
  assertEquals(r.total, { matches: 3, files: 2 });
  assertEquals(r.files.map((f) => f.path).sort(), ["src/cache.ts", "src/points.ts"]);
  const pts = r.files.find((f) => f.path === "src/points.ts")!;
  assertEquals(pts.hits, [{
    line: 1,
    text: "export function cachePositions(count: number): number[] {",
  }]);
  const ci = await inDir(d, (search) => search("cachepositions"));
  assertEquals(ci.total.matches, 4);
  assertEquals(r.stopped, undefined);
});

Deno.test("definition ranking: the file that DEFINES the name comes first and is marked", async () => {
  const d = await fixture();
  const r = await inDir(d, (search) => search("cachePositions"));
  assertEquals(r.files[0].path, "src/points.ts");
  assertEquals(r.files[0].defines, true);
  assertEquals(r.files[1].defines, undefined);
  assertEquals(r.files[1].hits!.length, 2); // cache.ts has MORE hits and still ranks second
});

Deno.test("word array: files holding more of the (rarer) words rank first", async () => {
  const d = await fixture();
  const r = await inDir(d, (search) => search(["retry", "overloaded", "529"], { files: "src/**" }));
  assertEquals(r.files[0].path, "src/retry.ts");
  assertEquals(r.files[1].path, "src/other.ts");
  assert(r.files[0].hits![0].line <= 2);
});

Deno.test("RegExp: a pattern, with its own flags", async () => {
  const d = await fixture();
  const r = await inDir(d, (search) => search(/retry-?after/i));
  assertEquals(r.total, { matches: 1, files: 1 });
  assertEquals(r.files[0].hits, [{ line: 3, text: "const retryAfter = 1;" }]);
  const g = await inDir(d, (search) => search(/status\s*===\s*529/g)); // a /g flag does not make .test stateful
  assertEquals(g.total.matches, 1);
});

Deno.test("files glob with no query LISTS files; **/ also matches the top level", async () => {
  const d = await fixture();
  const r = await inDir(d, (search) => search(undefined, { files: "**/*_test.ts" }));
  assertEquals(r.files.map((f) => f.path), ["src/x_test.ts", "x_test.ts"]);
  assertEquals(r.total.files, 2);
  assertEquals(r.files[0].hits, undefined);
});

Deno.test("totals and truncation: the result always says what it left out", async () => {
  const d = await fixture();
  const r = await inDir(d, (search) => search("retry", { limit: { files: 1, hits: 2 } }));
  assertEquals(r.total.files, 2);
  assertEquals(r.shown, { files: 1, hits: 2 });
  assertEquals(r.truncated, true);
  const all = await inDir(d, (search) => search(/retryAfter/));
  assertEquals(all.truncated, false);
  const ctx = await inDir(d, (search) => search(/retryAfter/, { context: 1 }));
  assertEquals(
    ctx.files[0].hits![0].text,
    "2: if (status === 529) retry();\n3: const retryAfter = 1;",
  );
});

Deno.test("entries: a SKILL.md/MEMORY.md WITH front matter is an entry wherever it lives, ranked, not listed as lines", async () => {
  const d = await fixture();
  // A library root, by PATH.
  const r = await inDir(
    d,
    (search) => search(["stall", "stream", "silent"], { in: ".loom/library" }),
  );
  assertEquals(r.entries!.map((e) => e.name), ["stream-silences", "pdf-plugins"]);
  assertEquals(r.entries![0].path, ".loom/library/stream-silences/MEMORY.md");
  assertEquals(r.entries![0].description, "A Bedrock stream that goes silent mid-turn");
  assertEquals(r.total.entries, 2);
  assertEquals(r.files, [], "an entry file is ranked as an entry, not repeated as lines");
  // The whole workdir (the default): the stray entry under docs/ is an entry too, and the SKILL.md with NO
  // front matter is an ordinary file, found by line.
  const all = await inDir(d, (search) => search(["stream"]));
  assertEquals(all.entries!.map((e) => e.name).sort(), [
    "pdf-plugins",
    "stray-entry",
    "stream-silences",
  ]);
  assertEquals(all.files.map((f) => f.path), ["docs/plain/SKILL.md"]);
  // An absolute path outside the workdir is shown absolute, ready for read().
  const other = await Deno.realPath(await Deno.makeTempDir({ prefix: "searchroot-" }));
  await Deno.mkdir(join(other, "e"));
  await Deno.writeTextFile(
    join(other, "e", "SKILL.md"),
    "---\nname: e\ndescription: gpu host\n---\n",
  );
  const abs = await inDir(d, (search) => search(["gpu"], { in: [other, ".loom/library"] }));
  assertEquals(abs.entries!.map((e) => e.path), [join(other, "e", "SKILL.md")]);
  // No entry files among the searched paths: no `entries` key at all.
  const code = await inDir(d, (search) => search("retry", { in: "src" }));
  assertEquals(code.entries, undefined);
});

// `in` takes PATHS only (Xiaohu, 2026-09-29; tracking:search-verb, "Can the keyword go?"): this agent's library
// roots reach it as the VALUE `loom.libraries`, an array of paths like any other, and the string "library" is a
// folder of that name — reported `missing` when there is none, and searched when there is. MUTANTS, each
// measured red here: the keyword expansion back (the bare module has no roots, so "library" throws instead of
// being reported missing or read as the folder); a missing path made fatal while another exists.
Deno.test('in takes PATHS only: an array of roots gives their entries; "library" is just a folder of that name', async () => {
  const d = await fixture();
  const libA = await Deno.realPath(await Deno.makeTempDir({ prefix: "searchlibA-" }));
  const libB = await Deno.realPath(await Deno.makeTempDir({ prefix: "searchlibB-" }));
  await Deno.mkdir(join(libA, "gpu-host"));
  await Deno.writeTextFile(
    join(libA, "gpu-host", "SKILL.md"),
    "---\nname: gpu-host\ndescription: which host has the GPU\n---\n",
  );
  const gone = join(libB, "not-yet"); // a root the prompt names that has no folder yet
  await inDir(d, async (search) => {
    // What `in: loom.libraries` is: an array of root paths — entries found, a root not there yet reported.
    const roots = await search(["gpu", "host"], { in: [libA, gone, libB] });
    assertEquals(roots.entries!.map((e) => e.path), [join(libA, "gpu-host", "SKILL.md")]);
    assertEquals(roots.missing, [gone], "a missing root is reported as the path it is");
    // Roots and a code path in one search; a root also passed twice is searched once.
    const mixed = await search(["gpu", "retry"], { in: ["src", libA] });
    assertEquals(mixed.entries!.map((e) => e.name), ["gpu-host"]);
    assert(mixed.files.some((f) => f.path === "src/retry.ts"), "and the path's code");
    assertEquals((await search(["gpu"], { in: [libA, libA] })).total.entries, 1);
    // "library" with no such folder: a missing PATH — reported beside one that exists, refused alone.
    const beside = await search("retry", { in: ["src", "library"] });
    assertEquals(beside.missing, ["library"]);
    assert(
      beside.files.some((f) => f.path === "src/retry.ts"),
      "and the path that exists is searched",
    );
    await assertRejects(() => search("x", { in: "library" }), Error, '"library" does not exist');
    // ...and with one, it is that folder and nothing else.
    await Deno.mkdir(join(d, "library", "probe"), { recursive: true });
    await Deno.writeTextFile(join(d, "library", "note.ts"), "retry\n");
    await Deno.writeTextFile(
      join(d, "library", "probe", "SKILL.md"),
      "---\nname: probe\ndescription: a folder named library\n---\n",
    );
    const folder = await search(["retry", "probe"], { in: "library" });
    assertEquals(folder.files.map((f) => f.path), ["library/note.ts"]);
    assertEquals(folder.entries!.map((e) => e.path), [join("library", "probe", "SKILL.md")]);
    assertEquals(folder.missing, undefined);
  });
});

Deno.test("in takes PATHS: any other word is a path too, and the refusal says in takes paths", async () => {
  const d = await fixture();
  await inDir(d, async (search) => {
    for (const w of ["LIBRARY", "Library", "libraries", "workdir", "library/"]) {
      await assertRejects(() => search("x", { in: w }), Error, "in takes PATHS", w);
      await assertRejects(() => search("x", { in: [w] }), Error, "in takes PATHS", w);
    }
    await assertRejects(() => search("x", { in: [] }), Error, "a path or an array of paths");
    const two = await search("retry", { in: ["src/retry.ts", "src"] }); // a file, and a folder holding it
    assertEquals(two.total.files, 2, "a file reached twice is searched once");
  });
});

Deno.test("time budget: the walk and the match STREAM, so a stopped search returns what it found so far", async () => {
  // Measured on the prototype, which listed everything first: on a 437k-file tree the budget ran out in the
  // walk and the result was 'after 0 files'. A clock that ticks once per check makes this deterministic: 40
  // ticks is far less than listing this tree takes (about one per folder: 101), so a list-then-match
  // search finds nothing, and a streamed one has matched the first files by then.
  const d = await Deno.realPath(await Deno.makeTempDir({ prefix: "searchbudget-" }));
  for (let i = 0; i < 100; i++) {
    await Deno.mkdir(join(d, "d" + String(i).padStart(3, "0")));
    for (let j = 0; j < 3; j++) {
      await Deno.writeTextFile(join(d, "d" + String(i).padStart(3, "0"), j + ".ts"), "needle\n");
    }
  }
  let t = 0;
  const ticking = makeSearch(() => t++, () => d);
  const r = await inDir(d, () => ticking("needle", { budgetMs: 40 }));
  assert(r.stopped, "the budget must run out");
  assertStringIncludes(r.stopped!, "what was found so far is here");
  assert(r.total.files > 0, "a stopped search returns what it found so far: " + r.stopped);
  assert(r.total.files < 300, "and it did stop");
  assertEquals(r.truncated, true);
  // Real time too: an already-passed budget stops, and says so.
  const now = await inDir(d, (search) => search("needle", { budgetMs: -1 }));
  assert(now.stopped?.startsWith("time budget"));
  // And a generous budget finds everything, with no `stopped`.
  const full = await inDir(d, (search) => search("needle"));
  assertEquals(full.total.files, 300);
  assertEquals(full.stopped, undefined);
});

Deno.test("grep habit: a string that looks like grep syntax and matches nothing comes back with a hint", async () => {
  const d = await fixture();
  // Measured: "makeRunTmpDir|makeRunDir", "RUN_NAME|run.*<ts>", "T\\d\\dZ" — each a literal matching nothing.
  const alt = await inDir(d, (search) => search("retryAfter|overloaded"));
  assertEquals(alt.total.matches, 0);
  assertStringIncludes(alt.hint!, "LITERAL");
  assertStringIncludes(alt.hint!, "RegExp");
  assertStringIncludes(
    alt.hint!,
    '["retryAfter","overloaded"]',
    "a bare a|b is offered as the word array it means",
  );
  for (const q of ["retry\\|529", "retry.*after", "T\\d\\dZ"]) {
    const r = await inDir(d, (search) => search(q));
    assert(r.hint, q + " must get a hint");
  }
  // No hint when the literal DID match, or when nothing in it looks like a pattern.
  const hit = await inDir(d, (search) => search("retry();"));
  assertEquals(hit.hint, undefined);
  const miss = await inDir(d, (search) => search("nothing-like-this"));
  assertEquals(miss.total.matches, 0);
  assertEquals(miss.hint, undefined);
  // Nor for a RegExp or a word array, which ARE what the hint recommends.
  assertEquals((await inDir(d, (search) => search(/zz|yy/))).hint, undefined);
  assertEquals(grepHint("plain words"), undefined);
});

Deno.test("refuses: unknown options, bad queries, a missing path, a bad depth, a query after an options object", async () => {
  const d = await fixture();
  await inDir(d, async (search) => {
    // deno-lint-ignore no-explicit-any
    await assertRejects(() => search("x", { path: "src" } as any), Error, 'has no "path" option');
    // deno-lint-ignore no-explicit-any
    await assertRejects(() => search([1] as any), Error, "query is");
    await assertRejects(() => search("x", { in: "nope" }), Error, "does not exist");
    await assertRejects(() => search("x", { depth: -1 }), Error, "depth is a whole number");
    await assertRejects(() => search("x", { depth: 1.5 }), Error, "depth is a whole number");
    // deno-lint-ignore no-explicit-any
    await assertRejects(() => (search as any)({ in: "src" }, {}), Error, "pass it alone");
  });
});

Deno.test("grants: an `in` outside --allow-read is REFUSED, and so is a symlink INTO it; the walk follows no link", async () => {
  const d = await fixture();
  const outside = await Deno.realPath(await Deno.makeTempDir({ prefix: "searchout-" }));
  await Deno.writeTextFile(join(outside, "secret.ts"), "cachePositions\n");
  // Two ways out through a link: as the `in` itself, and inside a searched tree.
  await Deno.symlink(outside, join(d, "out-link"));
  await Deno.symlink(outside, join(d, "src", "nested-out"));
  const script = join(d, "probe.ts");
  const mod = new URL("../loom/search.ts", import.meta.url).href;
  await Deno.writeTextFile(
    script,
    [
      "import { search } from " + JSON.stringify(mod) + ";",
      "const inside = await search('cachePositions', { in: 'src' });",
      "const errs = [];",
      "for (const p of [" + JSON.stringify(outside) + ", 'out-link']) {",
      "  try { await search('cachePositions', { in: p }); errs.push('allowed ' + p); } catch (e) { errs.push(String(e)); }",
      "}",
      "console.log(JSON.stringify({ inside: inside.total, files: inside.files.map((f) => f.path), errs }));",
    ].join("\n"),
  );
  const o = await new Deno.Command(Deno.execPath(), {
    args: [
      "run",
      "--allow-read=" + d,
      "--config",
      new URL("../deno.json", import.meta.url).pathname,
      script,
    ],
    cwd: d,
    stdout: "piped",
    stderr: "piped",
    stdin: "null",
  }).output();
  const text = new TextDecoder().decode(o.stdout) || new TextDecoder().decode(o.stderr);
  const out = JSON.parse(text);
  assertEquals(
    out.inside,
    { matches: 3, files: 2 },
    "src/nested-out is a link and is not followed",
  );
  assertEquals(out.errs.length, 2);
  for (const e of out.errs) assertStringIncludes(e, "outside what this repl may read");
});

Deno.test("the verb is specced for help() and named in the prompt's verb list", async () => {
  const { NATIVE_SPECS, signature } = await import("../loom/repl/verbspecs.ts");
  const { verbList } = await import("../loom/repl/verbs.ts");
  const sig = signature(NATIVE_SPECS.search);
  assertEquals(sig, "await search(query?, { in?, files?, depth?, limit?, context?, budgetMs? })");
  assertStringIncludes(verbList({ allowSh: true }), sig);
  for (const k of ["stopped", "hint", "entries", "total"]) {
    assertStringIncludes(NATIVE_SPECS.search.returns!, k, "help(search) documents " + k);
  }
});

async function libTree(): Promise<string> {
  const d = await Deno.realPath(await Deno.makeTempDir({ prefix: "searchlist-" }));
  const e = (name: string, desc: string) =>
    `---\nname: ${name}\ndescription: ${desc}\n---\n# ${name}\n`;
  const w = async (p: string, s: string) => {
    await Deno.mkdir(join(d, p, ".."), { recursive: true });
    await Deno.writeTextFile(join(d, p), s);
  };
  await w("SKILL.md", e("root", "the root of this library"));
  await w("a/SKILL.md", e("a", "how to do a"));
  await w("a/MEMORY.md", e("a", "what a run learned about a"));
  await w("a/tool.ts", "export const x = 1;\n");
  await w("a/b/SKILL.md", e("b", "a nested entry under a"));
  await w("plain/notes.md", "# notes, no front matter\n");
  return d;
}

Deno.test("listing: an options object ALONE lists — entries by front matter in path order, other files as paths", async () => {
  const d = await libTree();
  const all = await inDir(d, (search) => search({}));
  assertEquals(
    all.entries,
    [
      { name: "root", description: "the root of this library", path: "SKILL.md" },
      { name: "a", description: "what a run learned about a", path: "a/MEMORY.md" },
      { name: "a", description: "how to do a", path: "a/SKILL.md" },
      { name: "b", description: "a nested entry under a", path: "a/b/SKILL.md" },
    ].sort((x, y) => (x.path < y.path ? -1 : 1)),
    "unranked, no score, path order",
  );
  assertEquals(all.files.map((f) => f.path), ["a/tool.ts", "plain/notes.md"]);
  assertEquals(all.total, { matches: 0, files: 2, entries: 4 });
  // No arguments at all is the same listing of the workdir.
  assertEquals((await inDir(d, (search) => search())).entries!.length, 4);
  // The files glob narrows what is listed — entries included.
  const ts = await inDir(d, (search) => search({ files: "**/*.ts" }));
  assertEquals(ts.files.map((f) => f.path), ["a/tool.ts"]);
  assertEquals(ts.entries, undefined);
  // The old shape still lists: no query, options second.
  assertEquals(
    (await inDir(d, (search) => search(undefined, { files: "**/*.ts" }))).total.files,
    1,
  );
});

Deno.test("depth: 0 = the root's own files, 1 = its immediate subfolders too, default all — in both modes", async () => {
  const d = await libTree();
  const names = (r: { entries?: { path: string }[] }) => (r.entries ?? []).map((e) => e.path);
  assertEquals(names(await inDir(d, (search) => search({ depth: 0 }))), ["SKILL.md"]);
  assertEquals(names(await inDir(d, (search) => search({ depth: 1 }))), [
    "SKILL.md",
    "a/MEMORY.md",
    "a/SKILL.md",
  ]);
  assertEquals((await inDir(d, (search) => search({ depth: 1 }))).files.map((f) => f.path), [
    "a/tool.ts",
    "plain/notes.md",
  ]);
  // The view readLib appended: an entry and the entries directly under it.
  const view = await inDir(d, (search) => search({ in: "a", depth: 1 }));
  assertEquals(names(view), ["a/MEMORY.md", "a/SKILL.md", "a/b/SKILL.md"]);
  assertEquals(view.files.map((f) => f.path), ["a/tool.ts"]);
  // A query honours depth too.
  const q0 = await inDir(d, (search) => search(["nested"], { depth: 1 }));
  assertEquals(q0.entries, undefined, "a/b is two levels down");
  const q2 = await inDir(d, (search) => search(["nested"], { depth: 2 }));
  assertEquals(names(q2), ["a/b/SKILL.md"]);
  assertEquals(
    names(await inDir(d, (search) => search(["nested"]))),
    ["a/b/SKILL.md"],
    "default: unlimited",
  );
});

Deno.test("a missing `in` path is reported, not fatal, while another exists — the prompt names roots that may not exist yet", async () => {
  const d = await libTree();
  const r = await inDir(d, (search) => search(["nested"], { in: ["a", ".loom/library"] }));
  assertEquals(r.missing, [".loom/library"]);
  assertEquals(r.entries!.map((e) => e.name), ["b"]);
  assertEquals((await inDir(d, (search) => search(["nested"], { in: "a" }))).missing, undefined);
});
