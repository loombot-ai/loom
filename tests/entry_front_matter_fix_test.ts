// `tools/entry_front_matter.ts --fix`, TESTED AS THE COMMAND IT IS - because the command is what promised.
//
// THE SHAPE (card t20261020-035139-91f8): the tool's own header, its `fix()` docstring, the pre-commit hook's
// refusal text and `tests/library_front_matter_guard_test.ts`'s failure message all say `--fix` quotes the
// value, and it did NOT - three times in one night. Commit 57652d4 replaced the literal field list in KEY with
// `FRONT_MATTER_FIELDS.join("|")` and wrote the group as `(?:`, while the loop below still destructured THREE
// groups out of the match. So `key` was the VALUE and `rest` was `undefined`: `key === "description"` was
// never true, every call refused with "the fault is not a `description` value", and the file was left
// BYTE-IDENTICAL. It took a push refused from OUTSIDE the repo being pushed - a retired entry under
// `_removed/` - for anyone to look.
//
// WHY THE COMMAND AND NOT THE FUNCTION: `fix()` is not exported and cannot be - importing this tool RUNS its
// scan. So every test here spawns the real thing through `withSpawned`/`childEnv`, which is the suite's one
// child-env builder (a temp HOME with no DENO_DIR re-downloads the whole tree: 1,490 ms against 154 ms).
//
// EVERY ASSERTION IS ABOUT BYTES. A repair that rewrites a body is a worse tool than no repair, so the body is
// compared byte for byte, and every value is read back through `frontMatter` - the reader every caller shares
// - rather than through the tool's own account of what it wrote.
import { assert, assertEquals } from "@std/assert";
import { fromFileUrl, join } from "@std/path";
import { frontMatter } from "../loom/front_matter.ts";
import { frontMatterProblems, libraryFrontMatterProblems } from "../loom/library.ts";
import { withSpawned } from "./spawned.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

const REPO = fromFileUrl(new URL("..", import.meta.url)).replace(/\/+$/, "");
const CONFIG = join(REPO, "deno.json");
const TOOL = join(REPO, "tools", "entry_front_matter.ts");
const dec = new TextDecoder();

/** The tool as the pre-commit hook runs it, with the config and the cwd named rather than inherited. */
async function tool(
  home: string,
  args: string[],
): Promise<{ code: number; text: string }> {
  return await withSpawned(Deno.execPath(), {
    args: ["run", "--config=" + CONFIG, "-A", TOOL, ...args],
    cwd: REPO,
    stdout: "piped",
    stderr: "piped",
    env: { HOME: home },
  }, async (child) => {
    const out = await child.output();
    return { code: out.code, text: dec.decode(out.stdout) + dec.decode(out.stderr) };
  });
}

/** A scratch HOME, removed afterwards: `~/.loom/library` under it is the only personal library these see. */
async function scratch<T>(fn: (home: string) => Promise<T>): Promise<T> {
  const home = await Deno.realPath(await scratchDir("fmfix-"));
  try {
    return await fn(home);
  } finally {
    await Deno.remove(home, { recursive: true }).catch(() => {});
  }
}

/** One entry file, from its front-matter lines and its body lines. */
const entry = (lines: string[], body: string[]) => ["---", ...lines, "---", "", ...body].join("\n");

/** THE BODY, as bytes: everything from the closing `---` to EOF. What a repair must not touch. */
const bodyOf = (text: string) => text.slice(text.indexOf("\n---", 3) + 4);

Deno.test("entry front matter --fix: a bare `: ` is quoted, the body is byte-identical, and a second run is a no-op", async () => {
  await scratch(async (home) => {
    const lib = join(home, ".loom", "library");
    const path = join(lib, "demo", "SKILL.md");
    await Deno.mkdir(join(lib, "demo"), { recursive: true });
    const asWritten = entry([
      "name: demo",
      "description: this description has a colon: and that is the trap",
      "as_of: 2026-10-19",
    ], ["# e", "", "A body whose bytes are not this tool's business."]);
    await Deno.writeTextFile(path, asWritten);
    assert(
      frontMatterProblems(asWritten, "SKILL.md").length > 0,
      "the fixture is the shape the tool exists for",
    );

    const first = await tool(home, ["--fix", path]);
    const repaired = await Deno.readTextFile(path);
    assertEquals(first.code, 0, "the repair exits 0: " + first.text);
    assert(first.text.includes("fixed:  " + path), "and it says what it did: " + first.text);

    // THE VALUE, THROUGH THE READER EVERY CALLER SHARES - not through the tool's own account of it.
    assertEquals(
      frontMatter(repaired)?.description,
      "this description has a colon: and that is the trap",
      "the value reads back exactly as the salvage reader read it",
    );
    assertEquals(frontMatterProblems(repaired, "SKILL.md"), [], "the guard is green on the result");
    assertEquals(
      libraryFrontMatterProblems([lib]).problems.map((p) => p.path),
      [],
      "and so is the walk over the root it lives in",
    );

    // THE BODY, BYTE FOR BYTE. A repair that rewrites a body is a worse tool than no repair.
    assertEquals(bodyOf(repaired), bodyOf(asWritten), "the repair does not touch the body");

    // AND A SECOND RUN IS A NO-OP - nothing found, nothing written, exit 0.
    const second = await tool(home, ["--fix", path]);
    assertEquals(second.code, 0, second.text);
    assert(
      second.text.includes("entry front matter: ok"),
      "nothing left to repair: " + second.text,
    );
    assert(!second.text.includes("fixed:  "), "and nothing was written: " + second.text);
    assertEquals(await Deno.readTextFile(path), repaired, "a second --fix is a no-op");
  });
});

Deno.test("entry front matter --fix: the post-fmt shape is repaired too, `as_of` included", async () => {
  await scratch(async (home) => {
    const lib = join(home, ".loom", "library");
    const path = join(lib, "swallowed", "SKILL.md");
    await Deno.mkdir(join(lib, "swallowed"), { recursive: true });
    // THE SHAPE `deno fmt` LEAVES (the guard test's stage two, measured): the key that follows the unquoted
    // description is INDENTED two spaces, and the salvage reader skips it - so `as_of` is gone from the read.
    // This is also the arm that threw `rest.trim()` of `undefined` while KEY was a non-capturing group.
    const asWritten = entry([
      "name: swallowed",
      "description: this one has a colon: inside",
      "  as_of: 2026-10-19",
    ], ["# e", ""]);
    await Deno.writeTextFile(path, asWritten);
    assertEquals(
      frontMatter(asWritten)?.as_of,
      undefined,
      "the fixture is the post-fmt shape: `as_of` is already lost to the read",
    );

    const out = await tool(home, ["--fix", path]);
    const repaired = await Deno.readTextFile(path);
    assertEquals(out.code, 0, out.text);
    assertEquals(
      frontMatter(repaired)?.as_of,
      "2026-10-19",
      "the repair quotes the description AND puts the indented key back on its own line",
    );
    assertEquals(frontMatter(repaired)?.description, "this one has a colon: inside");
    assertEquals(frontMatterProblems(repaired, "SKILL.md"), []);
    assertEquals(bodyOf(repaired), bodyOf(asWritten), "the body is still untouched");
  });
});

Deno.test('entry front matter --fix: `"` and a trailing `\\` survive, and a NAIVE quote would not', async () => {
  await scratch(async (home) => {
    const lib = join(home, ".loom", "library");
    const path = join(lib, "nasty", "SKILL.md");
    await Deno.mkdir(join(lib, "nasty"), { recursive: true });
    // THE WORST CASE, and both halves of it are deliberate: a `"` ends a naively quoted scalar early, and a
    // TRAILING `\` escapes the closing quote. `JSON.stringify` is a valid YAML double-quoted scalar, escapes
    // and all - which is why the repair is spelled that way and not `'"' + value + '"'`.
    const VALUE = 'the "fix" says a colon: here, and it ends with a backslash \\';
    const asWritten = entry([
      "name: nasty",
      "description: " + VALUE,
      "as_of: 2026-10-19",
    ], ["# e", ""]);
    await Deno.writeTextFile(path, asWritten);

    const out = await tool(home, ["--fix", path]);
    const repaired = await Deno.readTextFile(path);
    assertEquals(out.code, 0, out.text);
    assertEquals(frontMatter(repaired)?.description, VALUE, "the escaped value reads back exactly");
    assertEquals(frontMatterProblems(repaired, "SKILL.md"), []);

    // AND HERE IS WHAT THE OBVIOUS REPAIR WOULD HAVE DONE - asserted, not asserted-about. It is worth being
    // exact because the guard does NOT save you from this one: what a naive quote leaves behind is VALID
    // YAML, so `frontMatterProblems` is empty, the field is present, and the value is quietly TRUNCATED.
    const naive = entry([
      "name: nasty",
      'description: "' + VALUE + '"',
      "as_of: 2026-10-19",
    ], ["# e", ""]);
    assert(
      frontMatter(naive)?.description !== VALUE,
      "a plain quote-prefix-and-suffix does NOT read back: " + JSON.stringify(frontMatter(naive)),
    );
    assertEquals(
      frontMatterProblems(naive, "SKILL.md"),
      [],
      "and this guard is blind to it - the truncated value and the phantom key it leaves are valid YAML",
    );
  });
});

Deno.test("entry front matter --fix: a `description:` line in the BODY is not reparsed", async () => {
  await scratch(async (home) => {
    const lib = join(home, ".loom", "library");
    const path = join(lib, "bodytrap", "SKILL.md");
    await Deno.mkdir(join(lib, "bodytrap"), { recursive: true });
    // A fenced EXAMPLE in the body, at column 0, in the shape of the front matter itself. A repair that walks
    // every line of the FILE quotes this line too - and rewrites the file's own documentation.
    const asWritten = entry([
      "name: bodytrap",
      "description: a colon: in the front matter",
      "as_of: 2026-10-19",
    ], [
      "# e",
      "",
      "```",
      "description: a colon: in the BODY",
      "name: not-a-field",
      "```",
    ]);
    await Deno.writeTextFile(path, asWritten);

    const out = await tool(home, ["--fix", path]);
    const repaired = await Deno.readTextFile(path);
    assertEquals(out.code, 0, out.text);
    assertEquals(frontMatter(repaired)?.description, "a colon: in the front matter");
    assertEquals(
      bodyOf(repaired),
      bodyOf(asWritten),
      "the body — the fenced example included — comes back byte for byte",
    );
  });
});

Deno.test("entry front matter: a finding says WHICH root read it and whether it is under `_removed/`", async () => {
  await scratch(async (home) => {
    // A RETIRED ENTRY, and the reason this line exists: `_removed/` is skipped by the library LISTING and read
    // by `search` and by this guard, so an entry nobody has listed for months can still refuse a push - which
    // is what happened on 2026-10-20, to a push of a repo that does not contain the file.
    const path = join(home, ".loom", "library", "_removed", "old-thing", "MEMORY.md");
    await Deno.mkdir(join(home, ".loom", "library", "_removed", "old-thing"), { recursive: true });
    await Deno.writeTextFile(
      path,
      entry([
        "name: old-thing",
        "description: REMOVED 2026-10-20 - Was: something else entirely",
        "as_of: 2026-10-20",
      ], ["# e", ""]),
    );

    const out = await tool(home, []);
    assertEquals(out.code, 1, "a problem is a refusal: " + out.text);
    assert(out.text.includes("problem: " + path), "the finding names the file: " + out.text);
    assert(
      out.text.includes("the personal library"),
      "and the ROOT it was read in: " + out.text,
    );
    assert(
      out.text.includes("under `_removed/`"),
      "and that it is retired, which is the half no listing shows: " + out.text,
    );
  });
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
