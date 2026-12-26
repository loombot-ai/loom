// The library's LISTINGS, and there is ONE walker behind them:
// `subEntries` (loom/library.ts) — a folder per row, `path · name · description · as_of`. The prompt's
// `### The entries that ship with loom` section renders those rows as bullets, `read(<folder>)` renders
// them as its `Sub-entries (N):` block, and the public library page renders them under "In this entry".
//
// A folder holding both `README.md` and `AGENT.md` is ONE row. The test below compares the PROMPT'S SECTION
// with `subEntries`' rows, so a second walk on either side reds it.
//
// The browse view an agent gets in a repl — `search({ in, depth: 1 })` — is a DIFFERENT shape (`search`'s
// own, one row per FILE, ranked) and keeps its own test here: what they must agree on is WHO IS AN ENTRY,
// not how many rows a listing emits.
import { assert, assertEquals } from "@std/assert";
import { basename, join } from "@std/path";
import { BUILTIN_DIR, libraryContext, subEntries } from "../loom/library.ts";
import { read } from "../loom/repl/js/fileverbs.ts";
import { BEDROCK_LIMITS } from "../loom/providers/attachment_limits.ts";
import { setChildLimits } from "../loom/repl/sendable.ts";

// `read` refuses against the attachment limits the harness's init line sets, and a test process has no
// init line: the same limits a rollout gets, from the one place that defines them (as
// tests/read_folder_test.ts does).
setChildLimits(BEDROCK_LIMITS);
import { search } from "../loom/search.ts";
import { scratchDir } from "./fixtures/scratch.ts";

/** One entry file: the three front-matter fields a row is built from, then a body no listing may show. */
function entry(name: string, description: string, asOf: string): string {
  return `---\nname: ${name}\ndescription: ${description}\nas_of: ${asOf}\n---\n\nbody of ${name}\n`;
}

/** A throwaway library tree. Returns its path; caller removes it. */
async function tree(): Promise<string> {
  const dir = await scratchDir("library-read-test-");
  await Deno.mkdir(`${dir}/alpha`);
  await Deno.writeTextFile(
    `${dir}/alpha/README.md`,
    "---\nname: alpha\ndescription: How to alpha\n---\n\nbody of alpha\n",
  );
  await Deno.mkdir(`${dir}/beta`);
  await Deno.writeTextFile(
    `${dir}/beta/README.md`,
    "---\nname: beta\ndescription: What we learned\nas_of: 2026-01-01\n---\n\nbody of beta\n",
  );
  // A plain folder of files: NOT an entry, and must not be listed as one.
  await Deno.mkdir(`${dir}/scripts`);
  await Deno.writeTextFile(`${dir}/scripts/helper.py`, "print(1)\n");
  await Deno.writeTextFile(
    `${dir}/README.md`,
    "---\nname: root\ndescription: the root\n---\n\nthe root body\n",
  );
  return dir;
}

/** The bullets of the prompt's shipped-entries section, as `{ name, description, path }`: the path is the
 * root the section's read form names, joined with the bullet's name. */
function bullets(section: string): { name: string; description: string; path: string }[] {
  const lines = section.split("\n");
  const from = lines.findIndex((l) => l.startsWith("### The entries that ship with loom"));
  assert(from >= 0, "the section is in the prompt");
  const root = section.slice(from).match(/`await read\('(.+)\/<name>'\)`/);
  assert(root, "the section shows the read form once, with the root in it");
  const rows: { name: string; description: string; path: string }[] = [];
  for (let i = from; i < lines.length; i++) {
    const m = lines[i].match(/^- \*\*(.+?)\*\* — (.*)$/);
    if (!m) continue;
    rows.push({ name: m[1], description: m[2], path: join(root[1], m[1]) });
  }
  return rows;
}

Deno.test("search listing: DERIVED per call — mid-run writes and deletes both show up", async () => {
  // Why a listing read off the filesystem per call exists at all: an entry written into a writable root at
  // 09:57 on 2026-09-15 was not in that root's hand-written index until 12:22. A listing scanned per call
  // cannot be out of date.
  const dir = await tree();
  try {
    const names = async () =>
      (await search({ in: dir, depth: 1 })).files.filter((f) => f.lib).map((f) => f.lib!.name);
    assertEquals(await names(), ["root", "alpha", "beta"]);
    await Deno.mkdir(`${dir}/gamma`);
    await Deno.writeTextFile(`${dir}/gamma/README.md`, "---\nname: gamma\ndescription: new\n---\n");
    await Deno.remove(`${dir}/beta`, { recursive: true });
    assertEquals(await names(), ["root", "alpha", "gamma"], "the write and the delete both show");
    // A plain folder of files is not an entry; its file is listed as a file.
    const view = await search({ in: dir, depth: 1 });
    assertEquals(
      view.files.filter((f) => !f.lib).map((f) => f.path),
      [`${dir}/scripts/helper.py`],
    );
    assertEquals(view.files.length, 4, "ONE row per file: three entries and that plain one");
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("the prompt's section IS subEntries' rows: one folder one bullet, and read(folder) agrees", async () => {
  // THE ONE-WALKER ASSERTION. The prompt's list is COMPARED with
  // `subEntries(system)` row for row, and with what `read(<folder>)` prints — the same three renderings of
  // one function's answer. MUTANT: put a second walk back into `libraryContext` (the deleted `listEntries`,
  // one line per entry FILE, or any walk that counts a folder once per file) and `beta` — which holds both
  // entry files — comes back TWICE here and as `<folder>/README.md` rather than `<folder>`, so this reds.
  const dir = await scratchDir("library-one-walker-");
  try {
    await Deno.writeTextFile(join(dir, "README.md"), entry("root", "the root", "2026-01-01"));
    await Deno.mkdir(join(dir, "alpha"));
    await Deno.writeTextFile(
      join(dir, "alpha", "README.md"),
      entry("alpha", "How to alpha", "2026-01-02"),
    );
    // A folder holding BOTH entry files: ONE row, named and described by its OWN file.
    await Deno.mkdir(join(dir, "beta"));
    await Deno.writeTextFile(
      join(dir, "beta", "README.md"),
      entry("beta", "What we learned", "2026-01-03"),
    );
    await Deno.writeTextFile(
      join(dir, "beta", "AGENT.md"),
      entry("beta", "how to change beta", "2026-01-04"),
    );
    // A plain folder of files: an ASSET folder, not an entry, in every rendering.
    await Deno.mkdir(join(dir, "scripts"));
    await Deno.writeTextFile(join(dir, "scripts", "helper.py"), "print(1)\n");

    const rows = subEntries(dir);
    // ONE ROW FOR THE FOLDER WITH BOTH FILES, and it is the one README.md names.
    assertEquals(rows.map((r) => r.name), ["alpha", "beta"]);
    assertEquals(rows.map((r) => r.path), [join(dir, "alpha"), join(dir, "beta")]);
    assert(
      rows.every((r) => r.description !== "how to change beta"),
      "AGENT.md is not a second entry there",
    );

    const section = libraryContext(dir);
    const listed = bullets(section);
    assertEquals(
      listed,
      rows.map((r) => ({ name: r.name, description: r.description, path: r.path })),
      "the prompt's bullets are subEntries' rows, row for row: name, description, and root + name is the folder",
    );
    assertEquals(
      listed.filter((r) => r.name === "beta").length,
      1,
      "a folder holding both entry files is ONE bullet",
    );
    assert(
      listed.every((r) => !r.path.endsWith(".md")),
      `a bullet names the FOLDER, which is what read() takes: ${JSON.stringify(listed)}`,
    );
    assert(
      section.includes(`\`await read('${dir}/<name>')\``),
      "and it says which verb to call with it",
    );
    // `as_of` is NOT in the prompt (length), while `read(<folder>)` — a rendering a reader can act on —
    // carries it. Same rows, different rendering, which is the whole point of one walker.
    assert(!/2026-0\d-0\d/.test(section), "as_of stays out of the prompt");

    // THE SECOND SURFACE: read(<folder>) prints the same rows, path and name, in the same order.
    const out = await read(dir) as string;
    const block = out.slice(out.indexOf("Sub-entries ("), out.length);
    const readRows = block.split("\n").slice(1).filter((l) => l.startsWith("  "));
    assertEquals(readRows.length, rows.length, "read(folder) lists one row per entry folder too");
    assertEquals(
      readRows.map((l) => l.trim().split(" · ").slice(0, 2)),
      rows.map((r) => [r.path, r.name]),
      "the prompt and read(folder) agree row for row on paths and names",
    );
    assertEquals(
      Object.keys(rows[0]).sort(),
      ["as_of", "description", "name", "path"],
      "the shape the public library page's `In this entry` renders (loom-hq, asserted there by the same four fields)",
    );
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("the shipped list names its root ONCE, and every description is one line of at most 120 characters", () => {
  // The list is in every request of every agent, so its bytes are paid on every call: the shared root is
  // written once, and a row says WHEN TO READ in one sentence; the detail is the entry's body.
  const root = BUILTIN_DIR.replace(/\/+$/, "");
  const section = libraryContext(BUILTIN_DIR);
  const listing = section.slice(section.indexOf("### The entries that ship with loom"));
  const rows = subEntries(BUILTIN_DIR);
  assert(rows.length > 0, "the build ships entries");
  assertEquals(
    listing.split(root).length - 1,
    1,
    "the root path is written once, in the read form",
  );
  assertEquals(
    listing.split("\n").filter((l) => l.startsWith("- ")),
    rows.map((r) => `- **${basename(r.path)}** — ${r.description}`),
    "one line per shipped entry: its folder's name and its description, no path",
  );
  // And every entry nested under them, which `read(<folder>)` lists the same way.
  const all = (dir: string): typeof rows => subEntries(dir).flatMap((r) => [r, ...all(r.path)]);
  const long = all(BUILTIN_DIR).filter((r) => r.description.length > 120)
    .map((r) => r.name + " " + r.description.length);
  assertEquals(long, [], "descriptions over 120 characters");
  // A parent lists every child with the child's own description, so the two cannot drift apart.
  for (const parent of rows) {
    const text = Deno.readTextFileSync(join(parent.path, "README.md"));
    for (const child of subEntries(parent.path)) {
      const line = text.split("\n").find((l) => l.startsWith(`- [${basename(child.path)}](`));
      assert(line, `${parent.name} lists its child ${basename(child.path)}`);
      assert(line.endsWith(" — " + child.description), "parent row drifted: " + line);
    }
  }
});
