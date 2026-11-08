// THE JUDGE FOR FRONT MATTER — the thing the card said was missing.
//
// FOUR readers read `name`/`description` out of a README.md's front matter, and until 2026-10-09 nothing
// put them on the SAME bytes: `search` (loom/search.ts), `loom --doctor` (loom/doctor_library.ts), the
// library listing that goes into the prompt (loom/library.ts) and the task board's own dependency-free
// reader (loom/library/task-board/tasks.ts, which can import nothing). The first three were hand-rolled
// and had drifted; on the probe bytes kept in the library entry `hand-rolled-vs-the-real-thing` two of
// them answered differently for one file, and one of those answers fed the doctor's TF-IDF summary.
// A drift no test compares does not go RED — it just gives two answers — so this file is that
// comparison, and `want` in it comes from outside: an independent YAML parser (ruby 2.6.10's Psych,
// `ruby -ryaml -e 'p YAML.load(ARGF.read)'`, run on these very bytes on 2026-10-09) and @std/yaml.
//
// WHERE THE READERS DO NOT AGREE, THE DIVERGENCE IS A TEST AND NOT A COMMENT (see the last one): the
// board's reader is not a YAML parser, so the bytes it reads differently are pinned here, with the note
// the next round needs. What is not pinned is silence.
import { assert, assertEquals, assertThrows } from "@std/assert";
import { join } from "@std/path";
import { parse } from "@std/yaml";
import { parseFrontMatter } from "../loom/doctor_library.ts";
import { listEntries } from "../loom/library.ts";
import { create, readBoard } from "../loom/library/task-board/tasks.ts";
import { search } from "../loom/search.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

/** The front matter block of a fixture, so a case can be asked what YAML itself makes of it. */
const BLOCK = /^---\r?\n([\s\S]*?)\r?\n---/;

/**
 * Every reader, pointed at the SAME BYTES.
 *
 * Those bytes are a README.md whose third line is `description: <raw>`, plus a board record whose
 * `title` carries the same `<raw>`: `description` and `title` are one field to these readers — "one
 * scalar out of the front matter" — and the board has no `description` of its own to compare, because a
 * record's title IS its one line.
 *
 * The board's value goes through `String` because its `scalar` returns a boolean for `true` and a list
 * for `[]`; every reader here is being asked for the TEXT of a one-line field.
 */
async function readings(raw: string) {
  const dir = await Deno.realPath(await scratchDir("fmread-"));
  try {
    const text = [
      "---",
      "name: e",
      "description: " + raw,
      "as_of: 2026-10-09",
      "---",
      "",
      "# e",
      "",
      "body",
      "",
    ]
      .join("\n");
    const lib = join(dir, "lib");
    await Deno.mkdir(join(lib, "e"), { recursive: true });
    await Deno.writeTextFile(join(lib, "e", "README.md"), text);

    const board = join(dir, "board");
    await Deno.mkdir(join(board, "open"), { recursive: true });
    await Deno.writeTextFile(
      join(board, "open", "t1-e.md"),
      [
        "---",
        "id: t1",
        "title: " + raw,
        'created: "2026-10-09T00:00:00.000Z"',
        "---",
        "",
        "## Why",
        "",
        "x",
        "",
      ].join("\n"),
    );

    const entries = (await search(undefined, { in: lib })).files.filter((f) => f.lib);
    return {
      text,
      search: entries[0]?.lib?.description ?? "(NOT AN ENTRY)",
      doctor: parseFrontMatter(text).description ?? "(MISSING)",
      library: listEntries(lib)[0]?.description ?? "(NOT AN ENTRY)",
      board: String(readBoard(board).records[0]?.title),
    };
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
}

interface Case {
  /** The bytes after `description: ` — what is on disk, quotes and backslashes and all. */
  raw: string;
  /** The value all four readers must return, and the value YAML gives for the cases that ARE YAML. */
  want: string;
  /** Whether YAML reads this at all. */
  valid: boolean;
  why: string;
}

const CASES: Case[] = [
  {
    raw: 'ends with a quote: say "hi"',
    want: 'ends with a quote: say "hi"',
    valid: false,
    why: "NOT YAML (a second `: ` inside a plain scalar), and the bytes the card was opened on: " +
      "--doctor used to eat the trailing quote and truncate the value here, while search kept it",
  },
  {
    raw: '"say \\"hi\\" now, and a colon: here"',
    want: 'say "hi" now, and a colon: here',
    valid: true,
    why: "valid YAML: escapes to decode, and a colon that is inside the quotes",
  },
  {
    raw: '"a \\"quoted\\" word: and a colon, plus a tab\\there"',
    want: 'a "quoted" word: and a colon, plus a tab\there',
    valid: true,
    why: "the other probe file's own bytes: the backslash-quote and the backslash-t both decode",
  },
  {
    raw: "'a colon: and \"quotes\" inside'",
    want: 'a colon: and "quotes" inside',
    valid: true,
    why: "a single-quoted scalar: nothing to decode, and the colon stays",
  },
  {
    raw: "loom/search.ts:361",
    want: "loom/search.ts:361",
    valid: true,
    why: "a colon in a plain value is not an indicator unless a SPACE follows it",
  },
  {
    raw: "see https://jsr.io/@std/yaml for the escapes",
    want: "see https://jsr.io/@std/yaml for the escapes",
    valid: true,
    why: "// and @ in a plain scalar are plain text",
  },
  {
    raw: '"unterminated',
    want: "unterminate",
    valid: false,
    why:
      "NOT YAML (an unterminated quote), and TRUNCATED — the first and last CHARACTER go, which is " +
      "what the board's reader does to a quote it cannot parse; the point is that all four truncate it " +
      "the same way rather than one of them refusing the file",
  },
  {
    raw: '"hi" there',
    want: 'hi" ther',
    valid: false,
    why: "NOT YAML (content after a closed quoted scalar): again a truncation all four share — a " +
      "nonsense value, delivered identically, which is the price of the board's reader having no parser",
  },
];

Deno.test("front matter: the SAME bytes, four readers, one value — and the value real YAML gives", async () => {
  for (const c of CASES) {
    const r = await readings(c.raw);
    assertEquals(
      { search: r.search, doctor: r.doctor, library: r.library, board: r.board },
      { search: c.want, doctor: c.want, library: c.want, board: c.want },
      c.why,
    );
    // The case also says WHETHER it is YAML, and that is checked, so a fixture that quietly became
    // valid cannot stop testing the not-valid path.
    const block = BLOCK.exec(r.text)![1];
    if (c.valid) assertEquals(typeof parse(block), "object", c.why);
    else assertThrows(() => parse(block), Error, undefined, c.why);
  }
});

Deno.test("front matter: everything the board's own WRITER writes, its reader and YAML read alike", async () => {
  // The divergence the last test pins is only reachable by HAND-editing a record: the writer puts every
  // scalar through yamlScalar (JSON.stringify), and a JSON string is a valid YAML double-quoted scalar.
  // So this is the claim that matters for a board nobody edits by hand — and the bytes come from the
  // writer itself, not from a copy of its rules made here.
  const dir = await Deno.realPath(await scratchDir("fmwrite-"));
  try {
    const TITLES = [
      'a "quoted" title: with a colon',
      "back\\slash and a \t tab",
      "C# handling, and `code`",
      "true",
      "350",
      "  leading and trailing  ",
      "ünïcode 🎯 и кириллица",
      "line1\nline2",
    ];
    for (const title of TITLES) {
      const rec = await create({ dir, title, why: "w", acceptance: ["a"] });
      const text = await Deno.readTextFile(rec.path);
      const block = BLOCK.exec(text)![1];
      assertEquals(
        readBoard(dir).records.find((r) => r.id === rec.id).title,
        title,
        "the board's reader",
      );
      const fields = parse(block, { schema: "core" }) as Record<string, unknown>;
      assertEquals(String(fields.title), title, "@std/yaml on the same file");
    }
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("front matter: an unquoted date is TEXT — the doctor's date check reads a string, not a Date", () => {
  // The one place the schema choice in loom/front_matter.ts is load-bearing: @std/yaml's DEFAULT schema
  // resolves `as_of: 2026-10-09` to a Date (as ruby's YAML does), and checkDates in
  // loom/doctor_library.ts tests that field against /^\d{4}-\d{2}-\d{2}$/. Drop the schema and this
  // test goes red, rather than every memory in the library losing its date.
  const text = ["---", "name: e", "description: d", "as_of: 2026-10-09", "---", "body", ""].join(
    "\n",
  );
  const block = BLOCK.exec(text)![1];
  assertEquals(parseFrontMatter(text).as_of, "2026-10-09");
  const defaultSchema = parse(block) as Record<string, unknown>;
  assertEquals(
    defaultSchema.as_of instanceof Date,
    true,
    "which is what the default schema would give",
  );
});

Deno.test("front matter: what the board's dependency-free reader does NOT read as YAML — pinned, for the next round", async () => {
  // The four readers agree on the cases above; these are the ones where the board's does not, asserted
  // rather than commented because a divergence nobody asserts is the failure this whole file exists to
  // prevent. The card's note asks the next round to bring that reader to YAML (it may import nothing,
  // so it needs its own test against the same truth); WHEN THAT HAPPENS THIS TEST SHOULD GO RED AND BE
  // DELETED — it records a known hole, it is not a promise.
  const DIVERGENT: Array<{ raw: string; want: string; board: string; why: string }> = [
    {
      raw: "'it''s here'",
      want: "it's here",
      board: "it''s here",
      why: "a DOUBLED single quote is YAML's escape; the board only strips the outer pair",
    },
    {
      raw: "see #5 for the fix",
      want: "see",
      board: "see #5 for the fix",
      why: "`#` after a space starts a COMMENT in YAML; the board keeps it as text",
    },
  ];
  for (const c of DIVERGENT) {
    const r = await readings(c.raw);
    assertEquals(
      { search: r.search, doctor: r.doctor, library: r.library },
      { search: c.want, doctor: c.want, library: c.want },
      c.why,
    );
    assertEquals(r.board, c.board, c.why);
    assert(r.board !== r.search, "if the board agrees, this case has stopped being a divergence");
  }
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
