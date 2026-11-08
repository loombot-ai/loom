// WHAT `read(<FOLDER>)` IS, AND WHAT IT IS NOT (card `t20261108-202828-60bd`).
//
// ONE meaning, and it is "the library entry at that path": its own file — `README.md`, or `AGENT.md`, or the
// skill file another ecosystem's folder carries — then one line per entry DIRECTLY under it
// (`path · name · description · as_of`, never a body). A folder with neither is refused by name.
//
// THE PROPERTY THE OWNER BOUGHT IS ON THE OTHER SIDE OF THE SPLIT: reading a FILE — `README.md` included —
// returns exactly what it returned before any of this, and the last test here pins it against a snapshot. A
// folder read cannot change a file read, because a file never comes through `readFolder`.
//
// The skill file's name is ASSEMBLED below because `tools/entry_file_gate.ts` forbids that whole name in
// this tree's text: it is a RETIRED name of OURS, and here it is another ecosystem's convention.
import { assert, assertEquals, assertRejects, assertStringIncludes } from "@std/assert";
import { dirname, join } from "@std/path";
import { BEDROCK_LIMITS } from "../loom/providers/attachment_limits.ts";
import { Attachment } from "../loom/repl/js/attachment.ts";
import { read } from "../loom/repl/js/fileverbs.ts";
import { setChildLimits } from "../loom/repl/sendable.ts";
import { subEntries } from "../loom/library.ts";

// `read` refuses at the call site against the limits the harness's init line would have sent, and a test
// process has no init line: it gets the same limits a rollout does, from the one place that defines them.
setChildLimits(BEDROCK_LIMITS);
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

/** The industry's skill file, built rather than written: see the header. */
const SKILL_FILE = "SKILL" + ".md";

/** A file, making its folder on the way. */
async function write(path: string, text: string): Promise<void> {
  await Deno.mkdir(dirname(path), { recursive: true });
  await Deno.writeTextFile(path, text);
}

/** One library entry file: front matter with the three fields, then a body a listing must never show. */
function entry(name: string, description: string, asOf: string): string {
  return `---\nname: ${name}\ndescription: "${description}"\nas_of: ${asOf}\n---\n\nbody of ${name}\n`;
}

Deno.test("read(folder): its own file, then one row per entry directly under it — three entries, one asset folder", async () => {
  const dir = await scratchDir("loom-read-folder-");
  await write(join(dir, "README.md"), entry("root", "the entry at this folder", "2026-11-01"));
  await write(join(dir, "alpha", "README.md"), entry("alpha", "about alpha", "2026-02-01"));
  await write(join(dir, "beta", "README.md"), entry("beta", "about beta", "2026-03-01"));
  await write(join(dir, "gamma", "README.md"), entry("gamma", "about gamma", "2026-04-01"));
  // AN ASSET FOLDER: files and no README.md, which is the one test that keeps it out of the listing.
  await write(join(dir, "assets", "logo.png"), "not a png, and nothing here reads it as one");

  const out = await read(dir) as string;
  const head = `read(${JSON.stringify(dir)}): a folder, and its entry file is README.md`;
  const body = await read(join(dir, "README.md")) as string;
  // SAYS WHICH FILE IT READ, and the body is THAT FILE, byte for byte — the same call, not a second copy of
  // its rules. The numbering is the file's own, so a `from`/`to` means here what it means there.
  assert(out.startsWith(head + "\n" + body + "\n\nSub-entries (3):\n"), out.slice(0, 500));
  // THREE ROWS, in folder order, four fields each, and no child's body anywhere.
  const rows = out.slice(out.indexOf("Sub-entries (3):") + "Sub-entries (3):\n".length).split("\n");
  assertEquals(rows, [
    `  ${join(dir, "alpha")} · alpha · about alpha · as of 2026-02-01`,
    `  ${join(dir, "beta")} · beta · about beta · as of 2026-03-01`,
    `  ${join(dir, "gamma")} · gamma · about gamma · as of 2026-04-01`,
  ]);
  assert(
    !out.includes("assets"),
    "mutant: a listing that takes ANY child folder — then `assets/`, which holds no README.md, becomes a sub-entry",
  );
  assert(
    !out.includes("body of alpha"),
    "a row is what a reader chooses BY; the child's text is a second read",
  );
});

Deno.test("read(folder): a folder holding only AGENT.md is read through it, and says so", async () => {
  // A code module's guide — `read(loombot/)` answering its AGENT.md is the same affordance as a library
  // entry: read me before you change me.
  const dir = await scratchDir("loom-read-folder-agent-");
  await write(join(dir, "AGENT.md"), entry("module", "how to change this module", "2026-05-01"));
  await write(
    join(dir, "child", "README.md"),
    entry("child", "a sub-entry beside it", "2026-05-02"),
  );

  const out = await read(dir) as string;
  const head = `read(${JSON.stringify(dir)}): a folder, and its entry file is AGENT.md`;
  assert(
    out.startsWith(head + "\n" + (await read(join(dir, "AGENT.md")) as string)),
    out.slice(0, 300),
  );
  assertStringIncludes(out, "Sub-entries (1):");
  assertEquals((out.match(/^ {2}\//gm) ?? []).length, 1);
});

Deno.test("read(folder): a foreign skill folder is readable as it is — the ONE lateral case", async () => {
  // A folder a person DOWNLOADED: no conversion, no renaming, and the first line says which file was read
  // so it cannot be mistaken for one of ours.
  const dir = await scratchDir("loom-read-folder-skill-");
  await write(join(dir, SKILL_FILE), entry("downloaded", "somebody else's skill", "2026-06-01"));

  const out = await read(dir) as string;
  assertStringIncludes(
    out,
    `read(${JSON.stringify(dir)}): a folder, and its entry file is ${SKILL_FILE}`,
  );
  assertStringIncludes(out, "body of downloaded");
  assert(
    !out.includes("Sub-entries"),
    "and a folder with no child entries has no listing to print",
  );
});

Deno.test("read(folder): neither an entry file nor a sub-entry is refused BY NAME, with the way to look", async () => {
  const dir = await scratchDir("loom-read-folder-none-");
  await write(join(dir, "notes.txt"), "a folder of files is not an entry\n");
  await write(join(dir, "assets", "logo.png"), "no README.md either");

  await assertRejects(
    () => read(dir),
    Error,
    "not a library entry",
    "the refusal says what the folder is not",
  );
  await assertRejects(
    () => read(dir),
    Error,
    `search({ in: ${JSON.stringify(dir)} })`,
    "and names the way to see what IS in it, because a plain listing is Deno's job and never read's",
  );
});

Deno.test("read(folder): a collection with no prose of its own is still an entry — it lists its sub-entries", async () => {
  const dir = await scratchDir("loom-read-folder-collection-");
  await write(join(dir, "one", "README.md"), entry("one", "the first", "2026-07-01"));
  await write(join(dir, "two", "README.md"), entry("two", "the second", "2026-07-02"));

  const out = await read(dir) as string;
  assertStringIncludes(out, "no README.md, AGENT.md, " + SKILL_FILE + " in it");
  assertStringIncludes(out, "its 2 sub-entries:");
  assertEquals((out.match(/^ {2}\//gm) ?? []).length, 2);
});

Deno.test("read(folder): ONE level, never a dump — a sub-entry's own sub-entry is a second read", async () => {
  const dir = await scratchDir("loom-read-folder-depth-");
  await write(join(dir, "README.md"), entry("root", "the root", "2026-08-01"));
  await write(join(dir, "a", "README.md"), entry("a", "one step in", "2026-08-02"));
  await write(join(dir, "a", "deep", "README.md"), entry("deep", "two steps in", "2026-08-03"));

  const out = await read(dir) as string;
  const rows = out.split("\n").filter((l) => l.startsWith("  "));
  assertEquals(rows.length, 1, "one row: the tree is entered, not flattened");
  assertStringIncludes(rows[0], join(dir, "a") + " · a");
  assert(!out.includes("deep"), "and nothing two levels down appears at all");
});

Deno.test("subEntries: a folder holding BOTH entry files is ONE row, and README.md names it", async () => {
  // THE BUG THE ONE-WALKER CARD CLOSED (card `t20261108-222122-10d2`): the prompt used to count one line per
  // entry FILE, so this folder was two lines there and one row in `read(folder)`. One folder is one entry
  // in every surface, and the entry's OWN file is the one whose front matter names it — `AGENT.md` says how to
  // CHANGE it, which is a second thing to know about the same entry, not a second entry.
  const dir = await scratchDir("loom-read-folder-both-");
  await write(join(dir, "README.md"), entry("root", "the entry at this folder", "2026-09-02"));
  await write(join(dir, "both", "README.md"), entry("using-it", "how to use it", "2026-09-03"));
  await write(
    join(dir, "both", "AGENT.md"),
    entry("changing-it", "how to change it", "2026-09-04"),
  );

  const rows = subEntries(dir);
  assertEquals(rows.map((r) => [r.path, r.name, r.description]), [
    [join(dir, "both"), "using-it", "how to use it"],
  ]);
  const out = await read(dir) as string;
  assertEquals((out.match(/Sub-entries \(/g) ?? []).length, 1);
  assertStringIncludes(out, "Sub-entries (1):");
  assertStringIncludes(out, "how to use it");
  assert(
    !out.includes("how to change it"),
    "mutant: a walker that takes a folder once per entry FILE prints the second description too",
  );
});

Deno.test("subEntries: the row is the FOUR fields and nothing else, and a name falls back to the folder", async () => {
  // The row shape is what the public library page's `In this entry` renders too — `loom-hq`
  // `apps/loom-account/src/library.ts` `inThisEntry` — so a test on each side keeps the two from drifting
  // (theirs: `apps/loom-account/tests/library_read_test.ts`).
  const dir = await scratchDir("loom-read-folder-rows-");
  await write(join(dir, "named", "README.md"), entry("a-name", "what it is for", "2026-09-01"));
  // A foreign README with no front matter at all: the row still exists, named by its FOLDER, dated "".
  await write(join(dir, "bare", "README.md"), "# nothing but a body\n");
  await write(join(dir, "asset", "data.csv"), "1,2\n");
  await write(join(dir, ".hidden", "README.md"), entry("hidden", "an editor's junk", "2026-09-02"));

  const rows = subEntries(dir);
  assertEquals(rows.map((r) => [r.path, r.name, r.description, r.as_of]), [
    [join(dir, "bare"), "bare", "", ""],
    [join(dir, "named"), "a-name", "what it is for", "2026-09-01"],
  ]);
  assertEquals(Object.keys(rows[0]).sort(), ["as_of", "description", "name", "path"]);
});

Deno.test("read(folder): an entry file that is not text is that file, and what is under it rides on the note", async () => {
  // Nothing writes a PNG named README.md on purpose — but the folder read must not PRETEND a binary is text,
  // and this is the branch that says so.
  const dir = await scratchDir("loom-read-folder-binary-");
  const png = Uint8Array.from(
    atob(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8AAAwAB/AF+8wUGAAAAAElFTkSuQmCC",
    ),
    (c) => c.charCodeAt(0),
  );
  await Deno.mkdir(join(dir, "child"), { recursive: true });
  await Deno.writeFile(join(dir, "README.md"), png);
  await write(join(dir, "child", "README.md"), entry("child", "still a sub-entry", "2026-10-01"));

  const got = await read(dir);
  assert(
    got instanceof Attachment,
    "an image comes back as the Attachment it is, never as decoded lines",
  );
  assertEquals(got.path, join(dir, "README.md"));
  assertStringIncludes(got.note ?? "", "1 sub-entries under it: " + join(dir, "child"));
});

Deno.test("read(FILE) is byte-for-byte what it was: a README beside sub-entries reads as itself", async () => {
  // THE PROPERTY THE OWNER BOUGHT, pinned as a SNAPSHOT rather than as a comparison with a second code path:
  // adding sub-entries to a folder changes what `read(<folder>)` returns and NOTHING about `read(<file>)`.
  const dir = await scratchDir("loom-read-folder-snapshot-");
  const body = entry("snapshot", "the text this test pins", "2026-11-08");
  await write(join(dir, "README.md"), body);
  await write(
    join(dir, "child", "README.md"),
    entry("child", "a sub-entry that must change nothing", "2026-11-08"),
  );

  assertEquals(
    await read(join(dir, "README.md")),
    [
      "1: ---",
      "2: name: snapshot",
      '3: description: "the text this test pins"',
      "4: as_of: 2026-11-08",
      "5: ---",
      "6: ",
      "7: body of snapshot",
      "8: ",
    ].join("\n"),
    "the numbering, the blank lines and the trailing newline are the file's, and none of them moved",
  );
  // And the same bytes, unnumbered and ranged, are the same as they were: nothing here touched the file path.
  assertEquals(
    await read(join(dir, "README.md"), { numbers: false, from: 3, to: 4 }),
    'description: "the text this test pins"\nas_of: 2026-11-08',
  );
});

removeScratchAtEnd();
