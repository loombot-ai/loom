// The library's LISTINGS: `listEntries` (the prompt's list of system entries) and the browse view an agent
// gets in a repl, `search({ in, depth: 1 })`, which replaced `readLib` on 2026-09-28 (tracking:search-verb).
// readLib's own tests went with it; what they guarded that still matters — a DERIVED listing, both files of
// one entry, a plain folder not being an entry — is asserted here against search, and in tests/search_test.ts.
import { assert, assertEquals } from "@std/assert";
import { listEntries as list } from "../loom/library.ts";
import { search } from "../loom/search.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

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

Deno.test("search listing: DERIVED per call — mid-run writes and deletes both show up", async () => {
  // Why readLib existed, and why its replacement must keep it: an entry written into a writable root at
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

Deno.test("listEntries: a folder holding both entry files is listed ONCE PER FILE, not once", async () => {
  // The listing is how an entry is found at all, so a second entry file sitting beside an entry's own
  // file has to appear in it. First-match-wins made one hide the other in the listing exactly as it did
  // in the body — the same bug in the other half of the module, which is why both halves get a test.
  //
  // THE PAIR IS `README.md` + `AGENT.md` since 2026-11-08 (card t20261108-193153-57a1), the only pair a
  // folder can hold now: `README.md` is the entry's own file and `AGENT.md` is the one beside code.
  const dir = await tree();
  try {
    await Deno.writeTextFile(
      `${dir}/alpha/AGENT.md`,
      "---\nname: alpha\ndescription: what alpha taught us\n---\n\nthe second body\n",
    );
    const lines = list(dir).filter((e) => e.name === "alpha");
    assertEquals(lines.length, 2, "both files must be listed");
    // Each carries its OWN description — that is what makes two lines useful rather than noise.
    const byFile = Object.fromEntries(lines.map((l) => [l.path.split("/").pop(), l.description]));
    assertEquals(byFile["README.md"], "How to alpha");
    assertEquals(byFile["AGENT.md"], "what alpha taught us");
    // And the browse view an agent gets (search's listing, which replaced readLib) shows the memory too.
    const view = await search({ in: dir, depth: 1 });
    assert(
      view.files.some((f) => f.lib?.description === "what alpha taught us"),
      JSON.stringify(view),
    );
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
