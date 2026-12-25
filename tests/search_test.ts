// search() — the verb (loom/search.ts). Unit tests ported from the measured prototype (exp/search-measure,
// tools/libmeasure/search_verb_test.ts) plus the two fixes the measurement asked for: listing and matching
// STREAM, so a search that hits its budget returns what it found; and a string that looks like grep syntax
// and matches nothing comes back with a hint. Entries are recognised by FILE (README.md/README.md with front
// matter), wherever they live; `in` takes paths.
//
// THE CONTRACT (2026-10-19, card t20261019-055831-dbf5): EVERY matching file, in PATH order then LINE order (the
// file-level BM25 and the per-file `defines` marker went with the reordering), a hit's `text` the line AS
// `read` renders it, and `context` bringing the neighbouring lines back as further hits; a row holds its file's
// first HITS_PER_ROW matching lines and `more` counts the rest. The ENTRY ranking
// stays, because it was measured working and the prompt's first instruction leans on it.
//   deno test -A tests/search_test.ts < /dev/null
import { assert, assertEquals, assertRejects, assertStringIncludes } from "@std/assert";
import { join } from "@std/path";
import { DEFAULTS, grepHint, HITS_PER_ENTRY, HITS_PER_ROW, makeSearch } from "../loom/search.ts";
import { DEFAULT_MAX_INLINE_BYTES } from "../loom/worker/output.ts";
// `read` is here for ONE assertion — the read-vs-search line comparison below, which has to run the real
// verb rather than a copy of its rendering.
import { read } from "../loom/repl/js/fileverbs.ts";
import { setChildLimits } from "../loom/repl/sendable.ts";
import { scratchDir } from "./fixtures/scratch.ts";

async function fixture(): Promise<string> {
  const d = await Deno.realPath(await scratchDir("searchfx-"));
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
    ".loom/library/stream-silences/README.md",
    "---\nname: stream-silences\ndescription: A Bedrock stream that goes silent mid-turn\n---\n# Silent streams\nbody text about stall\n",
  );
  await w(
    ".loom/library/pdf-plugins/README.md",
    "---\nname: pdf-plugins\ndescription: A sandboxed iframe will not load the PDF plugin\n---\n# PDF\nmentions stream once\n",
  );
  await w(
    "docs/elsewhere/README.md",
    "---\nname: stray-entry\ndescription: an entry outside any library root, about a stream\n---\nbody\n",
  );
  // Named like an entry but no front matter: an ordinary markdown file, searched by line.
  await w("docs/plain/README.md", "# Notes\nthe stream stalls here\n");
  return d;
}

/**
 * Run `f` against the temp dir `d`. The directory is HANDED TO THE VERB — `makeSearch`'s second argument —
 * rather than installed by moving the process cwd: that cwd is process-wide, and `deno test --parallel` is
 * ONE process with one isolate per FILE, so while a chdir window is open every sibling file's `Deno.cwd()`
 * is THIS file's temp dir — which is deleted when the test ends. Measured with a chdir: a probe file
 * running beside this one saw 14 foreign cwds, every one of them a searchfx-/searchlist-/searchbudget- dir.
 */
const inDir = <T>(
  d: string,
  f: (search: ReturnType<typeof makeSearch>) => Promise<T>,
): Promise<T> => f(makeSearch(Date.now, () => d));

Deno.test("literal: smart-case, line numbers, one row per file; skips .git, .loom/sessions, .gitignore, binary, >1 MB", async () => {
  const d = await fixture();
  const r = await inDir(d, (search) => search("cachePositions"));
  // Case-SENSITIVE (it has a capital): the comment's "CachePositions" is not a hit.
  assertEquals(r.files.map((f) => f.path).sort(), ["src/cache.ts", "src/points.ts"]);
  assertEquals(
    r.files.reduce((n, f) => n + f.hits.length, 0),
    3,
    "every match is a hit line in a row",
  );
  assert(r.files.every((f) => f.lib === null), "no entry file here, and each row SAYS so");
  assert(r.files.every((f) => f.score === undefined), "nothing ranked these, so no score");
  const pts = r.files.find((f) => f.path === "src/points.ts")!;
  assertEquals(pts.hits, [{
    line: 1,
    text: "export function cachePositions(count: number): number[] {",
  }]);
  const ci = await inDir(d, (search) => search("cachepositions"));
  assertEquals(ci.files.reduce((n, f) => n + f.hits.length, 0), 4);
  assertEquals(r.stopped, undefined);
});

Deno.test("every match, in PATH order then LINE order — no file ranking, no reordering inside a file", async () => {
  const d = await fixture();
  // src/other.ts comes FIRST by path: there is no file ranking. Inside a file, the hits are the file's own order.
  const r = await inDir(d, (search) => search("retry"));
  assertEquals(r.files.map((f) => f.path), ["src/other.ts", "src/retry.ts"]);
  assertEquals(r.files[0].hits!.map((h) => h.line), [1, 2, 3, 4]);
  assertEquals(r.files[1].hits!.map((h) => h.line), [1, 2, 3]);
  assertEquals(r.files.reduce((n, f) => n + f.hits.length, 0), 7);
  assertEquals(
    r.truncated,
    false,
    "nothing was left out: under `DEFAULTS.rows`, so the cap did not fire",
  );
  // A file is a path and its hits.
  assertEquals(
    Object.keys(r.files[0]).sort(),
    ["hits", "lib", "path"],
    "one row shape, and the key with no value is simply absent",
  );
});

Deno.test("a word array is an OR of literals, and its files come back in PATH order too", async () => {
  const d = await fixture();
  const r = await inDir(d, (search) => search(["retry", "overloaded", "529"], { files: "src/**" }));
  // Every line holding ANY of the words, path order then line order — other.ts FIRST, though retry.ts
  // holds the rarer words.
  assertEquals(r.files.map((f) => f.path), ["src/other.ts", "src/retry.ts"]);
  assertEquals(r.files[0].hits!.map((h) => h.line), [1, 2, 3, 4]);
  assertEquals(r.files[1].hits!.map((h) => h.line), [1, 2, 3]);
});

Deno.test("RegExp: a pattern, with its own flags", async () => {
  const d = await fixture();
  const r = await inDir(d, (search) => search(/retry-?after/i));
  assertEquals(r.files.length, 1);
  assertEquals(r.files[0].hits, [{ line: 3, text: "const retryAfter = 1;" }]);
  const g = await inDir(d, (search) => search(/status\s*===\s*529/g)); // a /g flag does not make .test stateful
  assertEquals(g.files.length, 1);
});

Deno.test("files glob with no query LISTS files; **/ also matches the top level", async () => {
  const d = await fixture();
  const r = await inDir(d, (search) => search(undefined, { files: "**/*_test.ts" }));
  assertEquals(r.files.map((f) => f.path), ["src/x_test.ts", "x_test.ts"]);
  assertEquals(
    r.files.map((f) => f.lib),
    [null, null],
    "a listing's rows say which kind they are too",
  );
  assertEquals(r.files[0].hits, [], "a listing has no lines, and the field is still there");
});

Deno.test("a cap is the CALLER's, and the result still says when one cut", async () => {
  const d = await fixture();
  // NO CAP BY DEFAULT: both files, all seven lines. `limit` is the most ROWS, so capping at one leaves
  // src/other.ts whole (its four lines) and says a row was left out — a cap nobody was told about is the one
  // thing this verb must not do.
  const whole = await inDir(d, (search) => search("retry"));
  assertEquals(whole.files.map((f) => f.path), ["src/other.ts", "src/retry.ts"]);
  assertEquals(whole.truncated, false);
  const r = await inDir(d, (search) => search("retry", { limit: 1 }));
  assertEquals(r.files.map((f) => f.path), ["src/other.ts"]);
  assertEquals(
    r.files[0].hits!.map((h) => h.line),
    [1, 2, 3, 4],
    "a row is never cut, the LIST is",
  );
  assertEquals(r.truncated, true, "and the cut is reported");
  const all = await inDir(d, (search) => search(/retryAfter/));
  assertEquals(all.truncated, false);
  assertEquals(all.files[0].hits!.length, 1);
  // `context: n`: the lines either side of a hit come back as FURTHER HITS in line order — one entry per
  // LINE, not one joined string, so a hit with its context is exactly the block read() prints for those
  // lines.
  const ctx = await inDir(d, (search) => search(/retryAfter/, { context: 1 }));
  assertEquals(ctx.files[0].hits, [
    { line: 2, text: "if (status === 529) retry();" },
    { line: 3, text: "const retryAfter = 1;" },
  ]);
  // `context: n` and a caller's cap are different things, and neither touches the other.
  assertEquals(ctx.files.length, 1);
  // limit 0 shows nothing, and still says it cut.
  const none = await inDir(d, (search) => search("retry", { limit: 0 }));
  assertEquals(none.files.length, 0);
  assertEquals(none.truncated, true, "limit 0 cut everything, and says so");
});

// THE READ-VS-SEARCH LINE COMPARISON, run against the REAL `read`: it prints `NNN: <the line, byte for
// byte>` (loom/repl/js/fileverbs.ts), and this asserts that a hit's `text` IS that line. It was not —
// `.trim()` ate the indentation (610 of loom/search.ts's 750 lines disagreed, measured 2026-10-19) — and
// past LINE_CAP the rendering was a silent cut. MUTANT: put the `.trim()` back and this is red.
Deno.test("a hit's text is the line AS read() renders it: indentation kept, a long line cut and marked", async () => {
  // `read`'s attachment limits arrive on the repl's init line in production; here they are the test's own.
  setChildLimits({
    provider: "test",
    image: { bytes: 1e9, side: null, perRequest: null },
    document: { bytes: 1e9, perRequest: null },
  });
  const d = await fixture();
  const long = "const padded = /* " + "x".repeat(300) + " */ MARKER;";
  await Deno.writeTextFile(join(d, "src/wide.ts"), `plain\n  indented hit here\n${long}\n`);
  const file = join(d, "src/wide.ts");
  const asRead = async (line: number) => {
    const s = await read(file, { from: line, to: line }) as string;
    return s.slice(s.indexOf(": ") + 2); // drop read's own `NNN: ` prefix
  };
  await inDir(d, async (search) => {
    const indented = (await search("indented", { in: "src/wide.ts" })).files[0].hits![0];
    assertEquals(indented, { line: 2, text: "  indented hit here" });
    assertEquals(indented.text, await asRead(2), "the two verbs render the line the same way");
    // Past LINE_CAP the line is cut, and the cut is marked on BOTH sides where it happens — the one place
    // the two verbs differ, on purpose and visibly.
    const capped = (await search("MARKER", { in: "src/wide.ts" })).files[0].hits![0];
    assertEquals(capped.line, 3);
    assertEquals(await asRead(3), long, "read shows the whole line");
    assert(capped.text.startsWith("…"), "a cut at the front is marked: " + capped.text);
    assert(capped.text.includes("MARKER"), "and the window holds what matched");
    assertEquals(capped.text.length, 161, "160 chars of line plus the marker");
  });
});

Deno.test("entries: a README.md/README.md WITH front matter is a ROW like any other — ranked, and its lines are its own", async () => {
  const d = await fixture();
  // A library root, by PATH.
  const r = await inDir(
    d,
    (search) => search(["stall", "stream", "silent"], { in: ".loom/library" }),
  );
  // TWO ENTRIES, TWO ROWS, each carrying BOTH its front matter and its matching lines.
  assertEquals(r.files.map((f) => f.lib?.name), ["stream-silences", "pdf-plugins"]);
  assertEquals(r.files[0].path, ".loom/library/stream-silences/README.md");
  assertEquals(r.files[0].lib, {
    name: "stream-silences",
    description: "A Bedrock stream that goes silent mid-turn",
    asOf: "",
  });
  assert(r.files.every((f) => f.hits.length > 0), "an entry's matching lines are its own");
  assert(r.files.every((f) => typeof f.score === "number"), "and it was ranked");
  // The whole workdir (the default): the stray entry under docs/ is an entry too, and the README.md with NO
  // front matter is an ordinary file — its row says `lib: null`, and unranked rows come after ranked ones.
  const all = await inDir(d, (search) => search(["stream"]));
  assertEquals(all.files.filter((f) => f.lib).map((f) => f.lib!.name).sort(), [
    "pdf-plugins",
    "stray-entry",
    "stream-silences",
  ]);
  assertEquals(all.files.filter((f) => !f.lib).map((f) => f.path), ["docs/plain/README.md"]);
  assertEquals(all.files.at(-1)!.path, "docs/plain/README.md", "unranked rows come last");
  // An absolute path outside the workdir is shown absolute, ready for read().
  const other = await Deno.realPath(await scratchDir("searchroot-"));
  await Deno.mkdir(join(other, "e"));
  await Deno.writeTextFile(
    join(other, "e", "README.md"),
    "---\nname: e\ndescription: gpu host\n---\n",
  );
  const abs = await inDir(d, (search) => search(["gpu"], { in: [other, ".loom/library"] }));
  assertEquals(abs.files.map((f) => f.path), [join(other, "e", "README.md")]);
  // No entry files among the searched paths: every row says so the SAME way, `lib: null`.
  const code = await inDir(d, (search) => search("retry", { in: "src" }));
  assertEquals(code.files.every((f) => f.lib === null), true);
  assertEquals(code.files.every((f) => f.score === undefined), true);
});

// ── the query KIND decides the question, in BOTH halves (card t20261019-074316-e80c) ─────────────────────
// A literal string is matched AS WRITTEN by the hit lines AND by the entry ranking; only an array of words is
// tokenized. This is the case the card was opened by: a literal that finds nothing must not come back with
// entries ranked on words the caller never typed.
async function literalLibrary(): Promise<string> {
  const d = await Deno.realPath(await scratchDir("searchlit-"));
  const w = async (p: string, s: string) => {
    await Deno.mkdir(join(d, p, ".."), { recursive: true });
    await Deno.writeTextFile(join(d, p), s);
  };
  // Holds BOTH of the tokens a tokenizing entry half would extract from the literal in the first test below ('such' and
  // 'word'), so the mutant is measurable: without the fix, this entry is ranked and returned for a query whose
  // own words are in neither.
  await w(
    ".loom/library/such-words/README.md",
    "---\nname: such-words\ndescription: about such words\n---\n# Such words\ntext\n",
  );
  await w(
    ".loom/library/quiet/README.md",
    "---\nname: quiet\ndescription: nothing here\n---\n# quiet\n",
  );
  await w("src/a.ts", "const retry = 1;\n");
  return d;
}

Deno.test("a LITERAL that finds nothing does not come back with entries ranked on words nobody typed", async () => {
  const d = await literalLibrary();
  const r = await inDir(d, (search) => search("no-such-word-xyzzy"));
  // Measured BEFORE the fix, on the real library: total { matches: 0, files: 0, entries: 131 }, five of them
  // shown. The COUNT is nobody's to pin — the library grows — so what is pinned is that no entry is there.
  assertEquals(r.files, [], "0 hit lines, and no entry answered the question either");
  // The SAME words as a word ARRAY do rank that entry: the other half of the contract, and the reason the fix
  // belongs in the query KIND rather than in whether the entry ranking exists.
  const words = await inDir(d, (search) => search(["such", "word"], { in: ".loom/library" }));
  assertEquals(words.files.map((f) => f.lib?.name), ["such-words"], "the words DO answer it");
});

Deno.test("entries are ranked from the query AS WRITTEN — a phrase that is in an entry, and one that is not", async () => {
  const d = await literalLibrary();
  // Written verbatim in the name, the description and a heading: the entry comes back, and its score is the
  // count of occurrences in each FIELD times that field's weight (`WEIGHT` in loom/search.ts: name 6, keywords
  // 4, description and headings 3, body 1) — and the body is the WHOLE file, front matter included, so the
  // name's line is counted there too. 6 name + 3 description + 3 heading + 2 body = 14.
  const hit = await inDir(d, (search) => search("such words", { in: ".loom/library" }));
  assertEquals(hit.files.map((f) => f.lib?.name), ["such-words"]);
  assertEquals(hit.files[0].score, 14);
  // Both WORDS are in that entry, but "words such" is written nowhere: as a literal it answers nothing, and as
  // the words it is given it finds the entry. That is the whole difference between the two kinds.
  const miss = await inDir(d, (search) => search("words such", { in: ".loom/library" }));
  assertEquals(
    miss.files,
    [],
    "a literal answers the literal question, and no row answers this one",
  );
  const arr = await inDir(d, (search) => search(["words", "such"], { in: ".loom/library" }));
  assertEquals(arr.files.map((f) => f.lib?.name), ["such-words"]);
  // Smart case is the LINES' rule, and the entries keep it: a capital makes the literal
  // case-SENSITIVE for the entry ranking too, so the same word with and without one scores differently
  // (3 heading + 1 body for "Such", against 6 name + 3 description + 3 heading + 3 body for "such", whose
  // needle also finds the name "such-words"). The set is the ordinary-looking half; the score is what says
  // which question ran.
  const capital = await inDir(d, (search) => search("Such", { in: ".loom/library" }));
  assertEquals(capital.files.map((f) => f.lib?.name), ["such-words"]);
  assertEquals(capital.files[0].score, 4);
  const lower = await inDir(d, (search) => search("such", { in: ".loom/library" }));
  assertEquals(lower.files[0].score, 15);
});

// `in` takes PATHS only (Xiaohu, 2026-09-29; tracking:search-verb, "Can the keyword go?"): this agent's library
// roots reach it as the VALUE `loom.libraries`, an array of paths like any other, and the string "library" is a
// folder of that name — reported `missing` when there is none, and searched when there is. MUTANTS, each
// measured red here: the keyword expansion back (the bare module has no roots, so "library" throws instead of
// being reported missing or read as the folder); a missing path made fatal while another exists.
Deno.test('in takes PATHS only: an array of roots gives their entries; "library" is just a folder of that name', async () => {
  const d = await fixture();
  const libA = await Deno.realPath(await scratchDir("searchlibA-"));
  const libB = await Deno.realPath(await scratchDir("searchlibB-"));
  await Deno.mkdir(join(libA, "gpu-host"));
  await Deno.writeTextFile(
    join(libA, "gpu-host", "README.md"),
    "---\nname: gpu-host\ndescription: which host has the GPU\n---\n",
  );
  const gone = join(libB, "not-yet"); // a root the prompt names that has no folder yet
  await inDir(d, async (search) => {
    // What `in: loom.libraries` is: an array of root paths — entries found, a root not there yet reported.
    const roots = await search(["gpu", "host"], { in: [libA, gone, libB] });
    assertEquals(roots.files.map((f) => f.path), [join(libA, "gpu-host", "README.md")]);
    assertEquals(roots.files[0].lib?.name, "gpu-host", "the row carries the entry's front matter");
    assertEquals(roots.missing, [gone], "a missing root is reported as the path it is");
    // Roots and a code path in one search; a root also passed twice is searched once.
    const mixed = await search(["gpu", "retry"], { in: ["src", libA] });
    assertEquals(mixed.files.filter((f) => f.lib).map((f) => f.lib!.name), ["gpu-host"]);
    assert(mixed.files.some((f) => f.path === "src/retry.ts"), "and the path's code");
    assertEquals((await search(["gpu"], { in: [libA, libA] })).files.length, 1);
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
      join(d, "library", "probe", "README.md"),
      "---\nname: probe\ndescription: a folder named library\n---\n",
    );
    const folder = await search(["retry", "probe"], { in: "library" });
    assertEquals(
      folder.files.map((f) => f.path),
      [join("library", "probe", "README.md"), "library/note.ts"],
      "the ranked entry first, then the code row",
    );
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
    assertEquals(two.files.length, 2, "a file reached twice is searched once");
  });
});

Deno.test("time budget: the walk and the match STREAM, so a stopped search returns what it found so far", async () => {
  // Measured on the prototype, which listed everything first: on a 437k-file tree the budget ran out in the
  // walk and the result was 'after 0 files'. A clock that ticks once per check makes this deterministic: 40
  // ticks is far less than listing this tree takes (about one per folder: 101), so a list-then-match
  // search finds nothing, and a streamed one has matched the first files by then.
  const d = await Deno.realPath(await scratchDir("searchbudget-"));
  for (let i = 0; i < 100; i++) {
    await Deno.mkdir(join(d, "d" + String(i).padStart(3, "0")));
    for (let j = 0; j < 3; j++) {
      await Deno.writeTextFile(join(d, "d" + String(i).padStart(3, "0"), j + ".ts"), "needle\n");
    }
  }
  let t = 0;
  const ticking = makeSearch(() => t++, () => d);
  // `limit` is raised out of the way: the default row cap is 100 now, and this test is about the TIME
  // budget. Without this, `files.length < 300` would pass because the CAP fired, not the budget.
  const r = await inDir(d, () => ticking("needle", { budgetMs: 40, limit: 1000 }));
  assert(r.stopped, "the budget must run out");
  assertStringIncludes(r.stopped!, "what was found so far is here");
  assert(r.files.length > 0, "a stopped search returns what it found so far: " + r.stopped);
  assert(r.files.length < 300, "and it did stop");
  assertEquals(r.truncated, true, "and it says the answer is partial");
  // Real time too: an already-passed budget stops, and says so.
  const now = await inDir(d, (search) => search("needle", { budgetMs: -1 }));
  assert(now.stopped?.startsWith("time budget"));
  // And a generous budget finds everything, with no `stopped` - and a `limit` out of the way.
  const full = await inDir(d, (search) => search("needle", { limit: 1000 }));
  assertEquals(full.files.length, 300);
  assertEquals(full.stopped, undefined);
  assertEquals(full.truncated, false, "a search that finished says so the same way");
});

Deno.test("grep habit: a string that looks like grep syntax and matches nothing comes back with a hint", async () => {
  const d = await fixture();
  // Measured: "makeRunTmpDir|makeRunDir", "RUN_NAME|run.*<ts>", "T\\d\\dZ" — each a literal matching nothing.
  const alt = await inDir(d, (search) => search("retryAfter|overloaded"));
  assertEquals(alt.files.length, 0);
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
  assertEquals(miss.files.length, 0);
  assertEquals(miss.hint, undefined);
  // Nor for a RegExp or a word array, which ARE what the hint recommends.
  assertEquals((await inDir(d, (search) => search(/zz|yy/))).hint, undefined);
  assertEquals(grepHint("plain-word"), undefined);
});

Deno.test("refuses: unknown options, bad queries, a bad limit or context, a missing path, a bad depth, a query after an options object", async () => {
  const d = await fixture();
  await inDir(d, async (search) => {
    // deno-lint-ignore no-explicit-any
    await assertRejects(() => search("x", { path: "src" } as any), Error, 'has no "path" option');
    // deno-lint-ignore no-explicit-any
    await assertRejects(() => search([1] as any), Error, "pattern is");
    await assertRejects(() => search("x", { in: "nope" }), Error, "does not exist");
    await assertRejects(() => search("x", { depth: -1 }), Error, "depth is a whole number");
    await assertRejects(() => search("x", { depth: 1.5 }), Error, "depth is a whole number");
    // `limit` is ONE number: an object is refused rather than ignored.
    // deno-lint-ignore no-explicit-any
    const badLimit = { limit: { hits: 2 } } as any;
    await assertRejects(() => search("x", badLimit), Error, "limit is a whole number");
    await assertRejects(() => search("x", { limit: -1 }), Error, "limit is a whole number");
    await assertRejects(() => search("x", { context: 1.5 }), Error, "context is a whole number");
    // deno-lint-ignore no-explicit-any
    await assertRejects(() => (search as any)({ in: "src" }, {}), Error, "pass it alone");
  });
});

Deno.test("grants: an `in` outside --allow-read is REFUSED, and so is a symlink INTO it; the walk follows no link", async () => {
  const d = await fixture();
  const outside = await Deno.realPath(await scratchDir("searchout-"));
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
      "console.log(JSON.stringify({ inside: inside.files.length, files: inside.files.map((f) => f.path), errs }));",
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
  assertEquals(out.inside, 2, "two ROWS, and src/nested-out (a link) is not followed");
  assertEquals(out.errs.length, 2);
  for (const e of out.errs) assertStringIncludes(e, "outside what this repl may read");
});

Deno.test("the verb is specced for help() and named in the prompt's verb list", async () => {
  const { NATIVE_SPECS, signature } = await import("../loom/repl/verbspecs.ts");
  const { verbHelps } = await import("../loom/repl/verbs.ts");
  const sig = signature(NATIVE_SPECS.search);
  assertEquals(sig, "await search(pattern?, { in?, files?, depth?, limit?, context?, budgetMs? })");
  assertStringIncludes(verbHelps({ allowSh: true }), sig);
  for (const k of ["lib", "score", "hits", "truncated", "stopped", "hint", "missing"]) {
    assertStringIncludes(NATIVE_SPECS.search.returns!, k, "help(search) documents " + k);
  }
});

async function libTree(): Promise<string> {
  const d = await Deno.realPath(await scratchDir("searchlist-"));
  const e = (name: string, desc: string) =>
    `---\nname: ${name}\ndescription: ${desc}\n---\n# ${name}\n`;
  const w = async (p: string, s: string) => {
    await Deno.mkdir(join(d, p, ".."), { recursive: true });
    await Deno.writeTextFile(join(d, p), s);
  };
  await w("README.md", e("root", "the root of this library"));
  // A FOLDER HOLDING BOTH ENTRY NAMES: `README.md` is the entry's own file and `AGENT.md` is the second
  // name, beside code - since the rename (card t20261108-193153-57a1) that pair is the ONLY way one folder
  // holds two entry files, and before it this fixture wrote the same path twice and silently kept one.
  await w("a/README.md", e("a", "how to do a"));
  await w("a/AGENT.md", e("a", "what a run learned about a"));
  await w("a/tool.ts", "export const x = 1;\n");
  await w("a/b/README.md", e("b", "a nested entry under a"));
  await w("plain/notes.md", "# notes, no front matter\n");
  return d;
}

Deno.test("listing: an options object ALONE lists — entries by front matter in path order, other files as paths", async () => {
  const d = await libTree();
  const all = await inDir(d, (search) => search({}));
  // ONE array, in PATH order: an entry file carries its front matter in `lib`, every other file says null.
  assertEquals(all.files.map((f) => f.path), [
    "README.md",
    "a/AGENT.md",
    "a/README.md",
    "a/b/README.md",
    "a/tool.ts",
    "plain/notes.md",
  ]);
  assertEquals(all.files.find((f) => f.path === "README.md")!.lib, {
    name: "root",
    description: "the root of this library",
    asOf: "",
  });
  assertEquals(all.files.filter((f) => f.lib).length, 4, "four entry files, one row each");
  assertEquals(all.files.every((f) => f.hits.length === 0), true, "a listing matches nothing");
  assertEquals(all.files.every((f) => f.score === undefined), true, "and ranks nothing");
  assertEquals(all.truncated, false);
  // No arguments at all is the same listing of the workdir.
  assertEquals((await inDir(d, (search) => search())).files.filter((f) => f.lib).length, 4);
  // The files glob narrows what is listed — entries included.
  const ts = await inDir(d, (search) => search({ files: "**/*.ts" }));
  assertEquals(ts.files.map((f) => f.path), ["a/tool.ts"]);
  assertEquals(ts.files[0].lib, null, "a plain file says which kind it is too");
  // The query-less shape lists too: no query, options second.
  assertEquals(
    (await inDir(d, (search) => search(undefined, { files: "**/*.ts" }))).files.length,
    1,
  );
});

Deno.test("depth: 0 = the root's own files, 1 = its immediate subfolders too, default all — in both modes", async () => {
  const d = await libTree();
  const names = (r: { files: { path: string; lib: unknown }[] }) =>
    r.files.filter((f) => f.lib).map((f) => f.path);
  const paths = (r: { files: { path: string }[] }) => r.files.map((f) => f.path);
  assertEquals(names(await inDir(d, (search) => search({ depth: 0 }))), ["README.md"]);
  assertEquals(names(await inDir(d, (search) => search({ depth: 1 }))), [
    "README.md",
    "a/AGENT.md",
    "a/README.md",
  ]);
  assertEquals(
    paths(await inDir(d, (search) => search({ depth: 1 }))),
    ["README.md", "a/AGENT.md", "a/README.md", "a/tool.ts", "plain/notes.md"],
    "ONE array now: entries and plain files together, in path order",
  );
  // The view readLib appended: an entry and the entries directly under it.
  const view = await inDir(d, (search) => search({ in: "a", depth: 1 }));
  assertEquals(paths(view), ["a/AGENT.md", "a/README.md", "a/b/README.md", "a/tool.ts"]);
  // A query honours depth too.
  const q0 = await inDir(d, (search) => search(["nested"], { depth: 1 }));
  assertEquals(q0.files, [], "a/b is two levels down");
  const q2 = await inDir(d, (search) => search(["nested"], { depth: 2 }));
  assertEquals(names(q2), ["a/b/README.md"]);
  assertEquals(
    names(await inDir(d, (search) => search(["nested"]))),
    ["a/b/README.md"],
    "default: unlimited",
  );
});

Deno.test("a missing `in` path is reported, not fatal, while another exists — the prompt names roots that may not exist yet", async () => {
  const d = await libTree();
  const r = await inDir(d, (search) => search(["nested"], { in: ["a", ".loom/library"] }));
  assertEquals(r.missing, [".loom/library"]);
  assertEquals(r.files.map((f) => f.lib?.name), ["b"]);
  assertEquals((await inDir(d, (search) => search(["nested"], { in: "a" }))).missing, undefined);
});

// ── `_removed/` IS RETIRED, AND EVERY READER AGREES ───────────────────────────
// Card t20261020-033011-31c4, closed by the cleanup pass t20261020-035954-7bd3. Measured 2026-10-19:
// `search(["quoting inside repl code"], { in: loom.libraries })` returned `_removed/quoting-inside-repl-code/
// README.md` as a ranked ENTRY. The LISTING missed that folder only BY DEPTH (`subEntries` lists the depth-1
// FOLDERS, and a folder of retired entries holds no entry file at its top), while `entryOf` recognises an entry file at ANY depth - two readers disagreeing
// about one folder, and the one that disagreed was the one an agent acts on. This is the guard the card asked
// for: a fixture root holding one live entry and one retired one, asserting what search does with each.
Deno.test("search: a retired entry under `_removed/` is neither an entry nor a hit line", async () => {
  const d = await Deno.realPath(await scratchDir("searchremoved-"));
  try {
    const w = async (rel: string, s: string) => {
      await Deno.mkdir(join(d, rel, ".."), { recursive: true });
      await Deno.writeTextFile(join(d, rel), s);
    };
    await w(
      "live-thing/README.md",
      "---\nname: live-thing\ndescription: the one still in circulation\n---\n\nzebra-verb lives here.\n",
    );
    await w(
      "_removed/dead-thing/README.md",
      "---\nname: dead-thing\ndescription: REMOVED 2026-10-20 - retired\n---\n\nzebra-verb was retired.\n",
    );
    const search = makeSearch(Date.now, () => d);
    const r = await search("zebra-verb", { in: [d] });
    // BOTH ENTRIES ANSWER THIS WORD. The live one is ranked; the retired one is GONE - from `entries`,
    // and from the hit lines as well, so a retired entry cannot come back wearing either hat.
    assertEquals(r.files.map((f) => f.lib?.name), ["live-thing"], "only the live entry is ranked");
    assert(
      r.files.every((f) => !f.path.includes("_removed/")),
      "and no line inside `_removed/` comes back in any row",
    );
    assertStringIncludes(
      await Deno.readTextFile(join(d, "_removed", "dead-thing", "README.md")),
      "zebra-verb",
      "the word really is in the retired entry - the fixture would prove nothing otherwise",
    );
  } finally {
    await Deno.remove(d, { recursive: true });
  }
});
// ── THE LISTING'S CAP, AND THE ONE SHAPE (card t20261020-041001-f536) ──────────────────────────────────────
// The hit-line cap went with the counts, because the caller here is a program and can cut its own result. The
// LISTING keeps one — a listing of a huge tree cannot be unbounded — and this is the guard that the cap can
// never be silent: `truncated` says when it cut. MUTANT: drop `res.truncated` from the listing branch and
// this is red.
Deno.test("the same `limit` caps BOTH modes, and both say when they cut", async () => {
  const d = await libTree();
  const all = await inDir(d, (search) => search({}));
  assertEquals(all.files.length, 6, "six files, and nothing was left out");
  assertEquals(all.truncated, false);
  const cut = await inDir(d, (search) => search({ limit: 2 }));
  assertEquals(cut.files.map((f) => f.path), ["README.md", "a/AGENT.md"], "path order, first two");
  assertEquals(
    cut.truncated,
    true,
    "a cap nobody was told about is the failure this exists to prevent",
  );
  // ONE RULE FOR BOTH MODES: the same `limit` caps a SEARCH too, and says so the same way. MUTANT: take the
  // cap off the search half (or stop setting `truncated` there) and the two assertions below are red.
  const cutSearch = await inDir(d, (search) => search("a", { limit: 2 }));
  assertEquals(cutSearch.files.length, 2, "a search is capped by the same `limit` as a listing");
  assertEquals(cutSearch.truncated, true, "and a search says when it cut, exactly like a listing");
});

// The whole point of the change: one row shape, so no caller branches on "which kind of row is this". A code
// row, a ranked entry row and a listing row differ ONLY in `lib` (null or the front matter) and `score`
// (present only when the entry ranking scored it) — and an entry is ONE row carrying both its front matter
// and its own matching lines, never a ranked row plus a lines row. MUTANT: give an entry back to the entry
// half alone (hits: []) and the second assertion here is red.
Deno.test("one row shape: only `lib` and `score` differ between a code row, an entry row and a listing row", async () => {
  const d = await libTree();
  await inDir(d, async (search) => {
    const shape = (r: { files: { path: string }[] }) =>
      r.files.map((f) => Object.keys(f).sort().join(","));
    const code = await search("export", { in: "a/tool.ts" });
    assertEquals(shape(code), ["hits,lib,path"], "a plain file: no score, and `lib` says null");
    assertEquals(code.files[0].lib, null);
    assertEquals(code.files[0].hits.length, 1);
    const entry = await search(["learned"], { in: "a" });
    assertEquals(
      entry.files.length,
      1,
      "ONE row for an entry, never a ranked row plus a lines row",
    );
    assertEquals(shape(entry), ["hits,lib,path,score"]);
    assertEquals(entry.files[0].lib?.name, "a");
    assertEquals(entry.files[0].hits.length, 1, "and its matching line is in that same row");
    const list = await search({ in: "a", depth: 1 });
    assertEquals(new Set(shape(list)), new Set(["hits,lib,path"]), "a listing ranks nothing");
    assertEquals(list.files.length, 4);
  });
});

// A 300-CASE FILE IN ONE ENTRY: measured on 0.3.20, a search of such an entry folder returned 400 hit lines and
// 59 KB, past the ~8 KB the repl shows of a value, so the agent saw a preview and a pointer to a log. A row
// carries its file's first HITS_PER_ROW matching lines and `more`, the count of the rest — so the row still says
// how many matched — and `truncated` says a cap cut. MUTANT: return every hit and the size bound is red.
Deno.test("a file with hundreds of matching lines: its first HITS_PER_ROW hits, `more` counting the rest, under 8 KB", async () => {
  const d = await Deno.realPath(await scratchDir("searchcases-"));
  const entry = join(d, "lib", "precedents-entry");
  await Deno.mkdir(entry, { recursive: true });
  await Deno.writeTextFile(
    join(entry, "README.md"),
    "---\nname: precedents-entry\ndescription: Read before ruling on a refund case\n---\n# Precedents\nSee precedents.md.\n",
  );
  const cases = Array.from({ length: 300 }, (_, i) =>
    [
      `## Case ${i + 1}`,
      `Ruling: the refund for order ${
        1000 + i
      } was granted because the customer reported the defect within the window.`,
      "",
    ].join("\n"));
  await Deno.writeTextFile(join(entry, "precedents.md"), cases.join("\n"));
  const r = await inDir(d, (search) => search("refund", { in: "lib/precedents-entry" }));
  const row = r.files.find((f) => f.path.endsWith("precedents.md"))!;
  assertEquals(row.hits.length, HITS_PER_ROW, "the first HITS_PER_ROW matching lines");
  assertEquals(row.hits[0].line, 2, "in line order, from the top");
  assertEquals(row.more, 300 - HITS_PER_ROW, "and the row still says how many matched");
  assertEquals(r.truncated, true, "a cut is never silent");
  const bytes = new TextEncoder().encode(JSON.stringify(r)).length;
  assert(bytes < 8_000, `the result fits the repl's ~8 KB preview: ${bytes} B`);
  // A file under the cap is untouched: every hit, and no `more`.
  const few = await inDir(d, (search) => search("Read before", { in: "lib/precedents-entry" }));
  assertEquals(few.files.map((f) => [f.hits.length, f.more]), [[1, undefined]]);
  assertEquals(few.truncated, false);
  // With `context`, a match that comes back as the 20th hit's neighbour is in `hits`, so it is not in `more`.
  await Deno.writeTextFile(join(d, "all.txt"), "refund\n".repeat(40));
  const ctx = await inDir(d, (search) => search("refund", { in: "all.txt", context: 2 }));
  assertEquals(ctx.files[0].hits.map((h) => h.line), Array.from({ length: 22 }, (_, i) => i + 1));
  assertEquals(ctx.files[0].more, 18, "40 matched, 22 came back");
});

// A PHRASE IS A LITERAL TOO: "submit form" matches nothing unless those two words sit side by side, and it
// looks like nothing grep would write, so it came back with no rows and no hint. Measured on 0.3.20.
Deno.test("a phrase that matches nothing as a literal comes back with a hint offering its words as an array", async () => {
  const d = await fixture();
  const r = await inDir(d, (search) => search("overloaded status"));
  assertEquals(r.files.length, 0);
  assertStringIncludes(r.hint ?? "", "LITERAL");
  assertStringIncludes(r.hint ?? "", '["overloaded","status"]');
  const words = await inDir(d, (search) => search(["overloaded", "status"]));
  assert(words.files.length > 0, "and the array it offers does find the lines");
  // No hint when the phrase DID match as a literal, and none for one word.
  assertEquals((await inDir(d, (search) => search("retry when"))).hint, undefined);
  assertEquals(grepHint("nothing-like-this"), undefined);
  // Punctuation is not part of a word it offers.
  assertStringIncludes(grepHint("retry, backoff")!, '["retry","backoff"]');
});

// A LIBRARY SEARCH FITS THE PREVIEW BY DEFAULT. The repl shows about DEFAULT_MAX_INLINE_BYTES of a value, half
// head and half tail, so an agent that returns a result whole sees the top of it. A ranked search returns DEFAULTS.rankedRows rows by default and a
// scored row carries its first HITS_PER_ENTRY matching lines — the front matter in `lib` is what picks an entry.
// The fixture is sized like the real rows: a ~280-char description and a dozen matching body lines per entry.
async function bigLibrary(): Promise<string> {
  const d = await Deno.realPath(await scratchDir("searchbig-"));
  const body = (i: number) =>
    Array.from(
      { length: 12 + (i % 7) },
      (_, n) =>
        `- line ${n}: a stream that stalls mid-turn is not the same as a slow stream, and the stall says why`,
    ).join("\n");
  for (let i = 0; i < 40; i++) {
    const name = `entry-${String(i).padStart(2, "0")}`;
    await Deno.mkdir(join(d, "lib", name), { recursive: true });
    await Deno.writeTextFile(
      join(d, "lib", name, "README.md"),
      `---\nname: ${name}\ndescription: Read before changing how a ${
        "stream ".repeat(i % 5 + 1)
      }is read - what a stall looks like on the wire, the measured gap between the last event and the timeout, the two traps that cost a session to find, and which retry is safe after a partial answer was already shown to the person.\n---\n# ${name}\n${
        body(i)
      }\n`,
    );
  }
  // A plain file in the library: not an entry, so not scored, and it keeps HITS_PER_ROW lines.
  await Deno.writeTextFile(
    join(d, "lib", "entry-00", "notes.txt"),
    Array.from({ length: 30 }, (_, n) => `stream note ${n}`).join("\n"),
  );
  return d;
}

Deno.test("a ranked library search fits the repl's preview by default, in the ranking's own order", async () => {
  const d = await bigLibrary();
  const q = ["stream", "stall"];
  const full = await inDir(d, (search) => search(q, { in: "lib", limit: 1000 }));
  const fullBytes = new TextEncoder().encode(JSON.stringify(full.files.slice(0, 100))).length;
  assert(
    fullBytes > DEFAULT_MAX_INLINE_BYTES,
    `the fixture is big enough to overflow: ${fullBytes} B`,
  );
  const r = await inDir(d, (search) => search(q, { in: "lib" }));
  const bytes = new TextEncoder().encode(JSON.stringify(r)).length;
  assert(
    bytes < DEFAULT_MAX_INLINE_BYTES * 0.85,
    `the default result fits the preview: ${bytes} B`,
  );
  assertEquals(
    r.files.length,
    DEFAULTS.rankedRows,
    "a ranked search returns DEFAULTS.rankedRows rows",
  );
  assertEquals(r.truncated, true, "and says it cut");
  assertEquals(
    r.files.map((f) => f.path).join(" "),
    full.files.slice(0, DEFAULTS.rankedRows).map((f) => f.path).join(" "),
    "the rows are the TOP of the ranking, in its order",
  );
  for (const f of r.files) {
    assert(f.score !== undefined && f.lib, `${f.path} is a scored entry row`);
    assertEquals(f.hits.length, HITS_PER_ENTRY, `${f.path} carries its first HITS_PER_ENTRY lines`);
    assertEquals(f.hits[0].line, 3, "from the top, the description line included");
    assert(f.more! > 0, "and `more` counts the rest");
  }
  // A raised limit brings more ROWS back; a scored row still carries HITS_PER_ENTRY lines and an unscored file
  // its HITS_PER_ROW.
  const notes = full.files.find((f) => f.path.endsWith("notes.txt"))!;
  assertEquals(notes.score, undefined);
  assertEquals(notes.hits.length, HITS_PER_ROW);
  assertEquals(notes.more, 30 - HITS_PER_ROW);
  assert(
    full.files.filter((f) => f.score !== undefined).every((f) => f.hits.length === HITS_PER_ENTRY),
  );
});

// A CODE SEARCH (no row scored) returns DEFAULTS.rows rows by default, in path order, each with its hit lines;
// a listing returns DEFAULTS.rows rows too.
Deno.test("a code search and a listing return DEFAULTS.rows rows by default, every hit line kept", async () => {
  const d = await Deno.realPath(await scratchDir("searchcode-"));
  for (let i = 0; i < 30; i++) {
    await Deno.writeTextFile(
      join(d, `f${String(i).padStart(2, "0")}.ts`),
      "const a = needle();\nconst b = 1;\nneedle(a);\nreturn needle;\n",
    );
  }
  const r = await inDir(d, (search) => search("needle"));
  assertEquals(r.files.length, DEFAULTS.rows, "a code search returns DEFAULTS.rows rows");
  assertEquals(r.truncated, true);
  assertEquals(r.files[0].path, "f00.ts", "in path order");
  assertEquals(
    r.files[DEFAULTS.rows - 1].path,
    `f${String(DEFAULTS.rows - 1).padStart(2, "0")}.ts`,
  );
  assert(
    r.files.every((f) => f.score === undefined && f.hits.map((h) => h.line).join() === "1,3,4"),
  );
  // A LISTING takes the same default.
  const l = await inDir(d, (search) => search({}));
  assertEquals(l.files.length, DEFAULTS.rows, "a listing returns DEFAULTS.rows rows");
  assertEquals(l.truncated, true);
});
