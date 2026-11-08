// THE FRONT-MATTER GUARD, AND WHAT IT IS FOR: every entry file in a library root must carry EVERY field its
// own front matter declares after `deno fmt` has been over it. A `description` holding a bare `: ` is the
// shape that breaks that, and it breaks it QUIETLY — measured 2026-10-19 in three readings of one file
// (card `t20261019-121452-8e5a`, and the mechanism is written out in `loom/library/AGENT.md`):
//
//   1. as written, `deno fmt --check` is RED — `Found 1 not formatted file` — which is the one reading a
//      writer could have seen;
//   2. `deno fmt` INDENTS the keys under that description, and from there `--check` prints `Checked 1 file`;
//   3. the reader answers through `lineFields` (the block is STILL not YAML), skips the indented line, and
//      `as_of` is gone: `frontMatter()` returns `name` and `description` alone, with nothing said anywhere.
//
// The pre-commit hook APPLIES fmt, so stage one is a red a writer never sees, and no later gate reds on the
// bytes fmt leaves. THIS FILE is the later gate, and the same predicate is what `tools/entry_front_matter.ts`
// refuses a commit with — one reading, two callers.
import { assert, assertEquals } from "@std/assert";
import { fromFileUrl, join } from "@std/path";
import { frontMatter } from "../loom/front_matter.ts";
import {
  BUILTIN_DIR,
  frontMatterProblems,
  libraryFrontMatterProblems,
  libraryRoots,
  userLibrary,
} from "../loom/library.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

/** The roots a run on this machine reads: the tree that ships with the code, then the personal library. */
const roots = () => libraryRoots(BUILTIN_DIR, userLibrary(undefined));

/** The repo root, from this file's location: the fixtures below are formatted with THIS tree's formatter. */
const REPO = fromFileUrl(new URL("..", import.meta.url)).replace(/\/+$/, "");
const CONFIG = join(REPO, "deno.json");

/** One entry file's findings as one string, so a failure PRINTS the files rather than a count of them. */
const shown = (p: { path: string; problems: string[] }) =>
  p.path + "\n    " + p.problems.join("\n    ");

/** A scratch directory holding a root of entries, removed afterwards. */
async function scratch<T>(fn: (dir: string) => T | Promise<T>): Promise<T> {
  const dir = await Deno.realPath(await scratchDir("fmguard-"));
  try {
    return await fn(dir);
  } finally {
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
}

/** `deno fmt` as this repo runs it, on ONE file: the formatter's own behaviour is one of the readings here. */
async function fmt(path: string, check: boolean): Promise<{ code: number; text: string }> {
  const args = ["fmt", "--config=" + CONFIG];
  if (check) args.push("--check");
  args.push(path);
  const out = await new Deno.Command(Deno.execPath(), { args, stdout: "piped", stderr: "piped" })
    .output();
  const dec = new TextDecoder();
  return { code: out.code, text: dec.decode(out.stdout) + dec.decode(out.stderr) };
}

/** One entry file, from its front-matter lines. */
const entry = (lines: string[]) => ["---", ...lines, "---", "", "# e", "", "body", ""].join("\n");

/** The file as a writer leaves it when the description holds a bare `: ` — stage one's bytes. */
const AS_WRITTEN = entry([
  "name: bad-entry",
  "description: this description has a colon: and that is the whole trap",
  "as_of: 2026-10-19",
]);

/** The same entry WELL FORMED: the description's colon is quoted, which is the whole fix. */
const WELL_FORMED = entry([
  "name: good-entry",
  'description: "this description has a colon: and that is the whole trap"',
  "as_of: 2026-10-19",
]);

Deno.test("library front matter: every entry file in both library roots parses as YAML and carries every field it declares", () => {
  const scan = libraryFrontMatterProblems(roots());
  // A WALK THAT FOUND NOTHING IS NOT A WALK THAT FOUND NO PROBLEMS. This root holds 24 entry files at the
  // time of writing (17 README.md, 6 README.md, 1 AGENT.md), so a floor under the count is what makes the
  // assertion below mean what it says. It is a floor and not an equality on purpose: adding an entry must
  // not require editing this line.
  assert(
    scan.checked.length >= 20,
    "the walk read only " + scan.checked.length + " entry file(s) under " + roots().join(", ") +
      " - it is not reading the tree, and a clean verdict from it means nothing",
  );
  assertEquals(
    scan.problems.map(shown),
    [],
    "an entry file's front matter is not YAML, or a field it declares comes back empty. The cause is a bare" +
      " `: ` inside a value (`description` is where it happens): QUOTE the whole value and run `deno fmt` on" +
      " the file - never `deno fmt` first, which is what indents the keys under that description and makes" +
      " the reader drop every key it indented. `deno run -A tools/entry_front_matter.ts` prints this same" +
      " list, and `--fix` quotes the value for you.",
  );
});

Deno.test("library front matter: red as written, still red after deno fmt indents as_of, green for a well-formed entry", async () => {
  await scratch(async (root) => {
    const bad = join(root, "bad", "README.md");
    const good = join(root, "good", "README.md");
    await Deno.mkdir(join(root, "bad"));
    await Deno.mkdir(join(root, "good"));
    await Deno.writeTextFile(bad, AS_WRITTEN);
    await Deno.writeTextFile(good, WELL_FORMED);

    // STAGE ONE — THE BYTES AS WRITTEN, and the walk reads them as a user root's would be read.
    const check1 = await fmt(bad, true);
    assert(
      check1.code !== 0,
      "stage 1: `deno fmt --check` was expected to be RED on the bytes as written; if deno fmt's markdown" +
        " formatting has changed, this whole test needs re-reading:\n" + check1.text,
    );
    const scan1 = libraryFrontMatterProblems([root]);
    assertEquals(scan1.checked.length, 2, "both fixture entries are read");
    assertEquals(scan1.problems.map((p) => p.path), [bad], scan1.problems.map(shown).join("\n"));
    assert(
      scan1.problems[0].problems.some((m) => m.includes("not YAML")),
      "stage 1: the guard names the real cause rather than only a missing field:\n" +
        scan1.problems[0].problems.join("\n"),
    );
    // AND THIS IS WHY A FIELD-PRESENCE GUARD ALONE IS NOT ENOUGH — the card's own prescription passes here:
    // the salvage reader recovers all three fields, because nothing has been indented yet.
    assertEquals(
      frontMatter(AS_WRITTEN)?.as_of,
      "2026-10-19",
      "stage 1: the reader still finds as_of in the file as written",
    );

    // STAGE TWO — THE HOOK'S OWN STEP. deno fmt APPLIES to those bytes, and exits 0.
    const apply = await fmt(bad, false);
    assertEquals(apply.code, 0, "stage 2: `deno fmt` on the file:\n" + apply.text);
    const after = await Deno.readTextFile(bad);
    assert(after !== AS_WRITTEN, "stage 2: deno fmt rewrote the file - that rewrite IS the trap");

    // STAGE THREE — EVERY OTHER GATE IS GREEN FROM HERE, AND THE FIELD IS GONE.
    const check3 = await fmt(bad, true);
    assertEquals(check3.code, 0, "stage 3: `deno fmt --check` after the apply:\n" + check3.text);
    assertEquals(
      frontMatter(after)?.as_of,
      undefined,
      "stage 3: `as_of` is GONE from the read, with no error anywhere: " +
        JSON.stringify(frontMatter(after)),
    );
    const scan3 = libraryFrontMatterProblems([root]);
    assertEquals(
      scan3.problems.map((p) => p.path),
      [bad],
      "stage 3: the guard still names the file after fmt has been over it:\n" +
        scan3.problems.map(shown).join("\n"),
    );
    assert(
      scan3.problems[0].problems.some((m) => m.includes("`as_of:`")),
      "stage 3: and it names the field that vanished, not just the file:\n" +
        scan3.problems[0].problems.join("\n"),
    );

    // AND THE WELL-FORMED ENTRY PASSES BOTH WAYS, byte for byte.
    assertEquals(
      frontMatterProblems(WELL_FORMED),
      [],
      "a well-formed entry is not a finding",
    );
    const goodScan = libraryFrontMatterProblems([join(root, "good")]);
    assertEquals(
      goodScan.problems.map(shown),
      [],
      "the guard passes the well-formed entry BEFORE fmt",
    );
    const goodCheck = await fmt(good, true);
    assertEquals(goodCheck.code, 0, "the well-formed entry is fmt-clean:\n" + goodCheck.text);
    assertEquals(
      await Deno.readTextFile(good),
      WELL_FORMED,
      "fmt leaves a well-formed entry BYTE-IDENTICAL, which is why the well-formed form is the fix",
    );
    assertEquals(
      libraryFrontMatterProblems([join(root, "good")]).problems.map(shown),
      [],
      "the guard passes the well-formed entry AFTER fmt too",
    );
  });
});

Deno.test("library front matter: kind and a long description are not required, and every entry's as_of is", () => {
  // `kind` IS NOT REQUIRED, and that is a decision — a plainer one since the rename (card
  // t20261108-193153-57a1): nothing declares one (0 of 481 entry files, measured 2026-10-19) and no reader
  // reads one - `kind` in `tools/library_inventory.ts` included. The KIND used to live in the file name;
  // now it lives nowhere, and `description` is what a reader selects on.
  assertEquals(
    frontMatterProblems(entry(["name: e", "description: d", "as_of: 2026-11-08"])),
    [],
  );
  // A LONG DESCRIPTION IS NOT THIS GUARD'S BUSINESS either: 500 characters is loud (it is on every listing
  // line, and `loom/doctor_library.ts` already refuses one over MAX_DESCRIPTION), and this guard is about
  // SILENT loss.
  assertEquals(
    frontMatterProblems(
      entry(["name: e", "description: " + "x".repeat(500), "as_of: 2026-11-08"]),
    ),
    [],
  );
  // A DECLARED FIELD OF ANY KIND MUST COME BACK — the rule that makes `kind` safe to add later.
  assert(
    frontMatterProblems(
      entry(["name: e", "description: d", "as_of: 2026-11-08", "kind: "]),
    )
      .some((m) => m.includes("`kind:`")),
    "a declared-but-empty `kind` is the same failure as a declared-but-empty `as_of`",
  );
  // ONE LINE is the whole shape rule, because "a field is one line in a listing" is `front_matter.ts`'s own
  // contract and a `|` block scalar would break the listing rather than the read.
  assert(
    frontMatterProblems(
      entry(["name: e", "description: |", "  two", "  lines", "as_of: 2026-11-08"]),
    ).some((m) => m.includes("more than one line")),
    "a block-scalar description is one finding",
  );
  // `as_of` IS REQUIRED OF EVERY ENTRY (owner, 2026-11-08; card t20261108-193153-57a1): it is the date the
  // person maintaining the entry last checked it and still agreed with it. The rule used to be
  // "optional on one file name and required on the other", and the file names are gone - so the case that
  // used to assert NO findings for an undated entry is now the case that asserts exactly one.
  assert(
    frontMatterProblems(entry(["name: e", "description: d"])).some((m) => m.includes("`as_of`")),
    "an entry with no date is a finding, whichever of the two names its file has",
  );
  assertEquals(
    frontMatterProblems(entry(["name: e", "description: d", "as_of: 2026-11-08"])),
    [],
    "and a dated one is clean",
  );
  assertEquals(
    frontMatterProblems(entry(["name: e", "description: d"])).length,
    1,
    "the same rule for the file beside code: the name decided nothing here any more",
  );
  // A FILE WITH NO BLOCK AT ALL is not an entry to `search` (`entryOf` returns undefined), so it is a finding
  // and the message says which reader does not see it.
  assert(
    frontMatterProblems("# just markdown, no block").some((m) => m.includes("does not open with")),
    "a README.md with no front matter is not an entry at all",
  );
  // AND THE POST-FMT SHAPE, written out by hand: the indent is the fingerprint, and the finding NAMES the
  // field so the repair is obvious.
  const swallowed = entry([
    "name: e",
    "description: this one has a colon: inside",
    "  as_of: 2026-10-19",
  ]);
  assert(
    frontMatterProblems(swallowed).some((m) =>
      m.includes("`as_of:` is declared and comes back EMPTY")
    ),
    "the indented key is named: " + frontMatterProblems(swallowed).join(" | "),
  );
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
