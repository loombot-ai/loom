// THE INVENTORY'S AREAS, AND THE THREE WAYS THEY HAVE BEEN WRONG (card t20261019-115959-9a51).
//
// Every test here is a FIXTURE, so what is asserted is the rule rather than tonight's number: a library is
// a throwaway tree and the "repo" is a throwaway tree of files the entries cite. Three rules are what the
// areas rest on, and each of the three was measured wrong on the real library in one night:
//
//   DEPTH            an entry FILED inside a folder that holds its own entry file is an entry (43 of them
//                    were invisible), and a plain folder is neither an entry nor descended into.
//   THE HOME         the entry's OWN first citation, front matter first, whether or not the repo still has
//                    that path — a deleted file used to move an entry to another area silently.
//   NO TRUNCATION    every area is printed. The report printed 20 and dropped 9 without saying so.
import { assert, assertEquals } from "@std/assert";
import { inventory, report, run } from "../tools/library_inventory.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

/** A throwaway repo: the files the fixture entries cite. A citation of anything else is a GONE one. */
async function repo(): Promise<string> {
  const dir = await scratchDir("inv-repo-");
  for (
    const f of [
      "relay/peer/main.ts",
      "loombot/web.ts",
      "tests/one_test.ts",
      "tools/hooks/pre-commit",
    ]
  ) {
    await Deno.mkdir(dir + "/" + f.split("/").slice(0, -1).join("/"), { recursive: true });
    await Deno.writeTextFile(dir + "/" + f, "// the thing\n");
  }
  await Deno.writeTextFile(dir + "/deno.json", "{}\n");
  return dir;
}

/** One entry folder, written under `dir`. `body` is the README.md's text after the front matter. */
async function entry(dir: string, name: string, fm: string, body: string, file = "README.md") {
  await Deno.mkdir(dir + "/" + name, { recursive: true });
  await Deno.writeTextFile(dir + "/" + name + "/" + file, "---\n" + fm + "\n---\n\n" + body);
}

Deno.test("inventory: a FILED entry is an entry, and the loader does not reach it", async () => {
  const lib = await scratchDir("inv-lib-");
  const at = await repo();
  try {
    await entry(
      lib,
      "flat",
      "name: flat\ndescription: a root entry",
      "It cites `relay/peer/main.ts`.",
    );
    // A CATEGORY: its own entry file AND an entry of its own — the shape a filed area takes.
    await entry(lib, "cat", "name: cat\ndescription: the area", "It cites `loombot/web.ts`.");
    await entry(
      lib,
      "cat/member",
      "name: member\ndescription: filed",
      "It cites `loombot/web.ts`.",
    );
    // A plain folder of files: not an entry, and not descended into.
    await Deno.mkdir(lib + "/loose", { recursive: true });
    await Deno.writeTextFile(lib + "/loose/notes.md", "not an entry\n");

    const inv = await inventory(lib, at);
    assertEquals(inv.entries.map((e) => e.name), ["cat", "cat/member", "flat"]);
    assertEquals(inv.notEntries, ["loose"], "a folder with no entry file is not an entry");
    // NAMED BY ITS PATH, so a filed entry cannot collide with a root entry of the same folder name.
    const member = inv.entries.find((e) => e.name === "cat/member")!;
    assertEquals(member.folder, "member");
    assertEquals(member.home, "loombot/");
    // THE LOADER'S OWN ANSWER, not a second opinion about depth: `listEntries` is one level, so it reads
    // the two root entries and cannot reach the filed one.
    assertEquals(inv.entries.filter((e) => e.readByLoader).map((e) => e.name), ["cat", "flat"]);
    assertEquals(member.readByLoader, false);
  } finally {
    await Deno.remove(lib, { recursive: true });
    await Deno.remove(at, { recursive: true });
  }
});

Deno.test("inventory: a citation the repo no longer has does NOT move the entry out of its area", async () => {
  const lib = await scratchDir("inv-lib-");
  const at = await repo();
  try {
    // The tracer from the real library: the FIRST cited path is one the repo no longer has, and the first
    // path it DOES have is in another area. The area is the one the entry NAMES.
    await entry(
      lib,
      "filed-elsewhere",
      "name: filed-elsewhere\ndescription: notices in `loombot/web_panel_js.ts`",
      "See `loombot/web_panel_js.ts` for the notice, and `tests/one_test.ts` for the pin.",
    );
    // Only dead citations: it is still in the area it names, and it is still UNJUDGED (a gone path is not
    // evidence that the entry is about this repo, so it cannot become a verdict).
    await entry(
      lib,
      "only-gone",
      "name: only-gone\ndescription: nothing live",
      "It cites `client/gone.ts`.",
    );

    const inv = await inventory(lib, at);
    const filed = inv.entries.find((e) => e.name === "filed-elsewhere")!;
    assertEquals(
      filed.home,
      "loombot/",
      "the area is the one the entry's own first citation names",
    );
    assertEquals(filed.homeFrom, "its own front matter");
    assertEquals(filed.homeGone, true);
    // TWO citations of it: the description line and the body — the entry says it twice.
    assertEquals(filed.cited[0].token, "loombot/web_panel_js.ts");
    assertEquals(filed.cited[0].at, "README.md:3", "the front matter is read first");
    assertEquals(filed.gone.map((g) => g.token), [
      "loombot/web_panel_js.ts",
      "loombot/web_panel_js.ts",
    ]);
    assertEquals(filed.homeAt, "loombot/web_panel_js.ts (README.md:3)");
    assertEquals(filed.verdict, "path", "a LIVE citation still decides the verdict");
    assertEquals(filed.why.startsWith("tests/one_test.ts"), true);

    // The text avoids this repo's own PART_NAMES (`loombot` is one): naming one would make the entry a
    // `name` entry, which is a different question from the one asked here.
    const only = inv.entries.find((e) => e.name === "only-gone")!;
    assertEquals(only.home, "client/");
    assertEquals(only.verdict, "unjudged", "a gone path is not evidence; the entry is a question");
  } finally {
    await Deno.remove(lib, { recursive: true });
    await Deno.remove(at, { recursive: true });
  }
});

Deno.test("inventory: a file at the repo root is (repo root), not /", async () => {
  // Seven real entries reported home "/", which no area matched: they were in no area at all and nothing
  // said so. A root file's folder is the root.
  const lib = await scratchDir("inv-lib-");
  const at = await repo();
  try {
    await entry(
      lib,
      "rootfile",
      "name: rootfile\ndescription: config",
      "Read `deno.json` before this.",
    );
    const inv = await inventory(lib, at);
    assertEquals(inv.entries[0].home, "(repo root)");
    assertEquals(inv.entries.filter((e) => e.home === "/").length, 0);
  } finally {
    await Deno.remove(lib, { recursive: true });
    await Deno.remove(at, { recursive: true });
  }
});

Deno.test("report: every area is printed, and each number says which sentence it is", async () => {
  const lib = await scratchDir("inv-lib-");
  const at = await repo();
  try {
    // 25 areas, which is more than the top-20 slice the report used to print: the 21st to the 25th fell
    // off the end, and `tools/agent-ab/` and `tools/sessreview/` are that shape in the real library.
    for (let i = 0; i < 25; i++) {
      await Deno.mkdir(at + "/tools/a" + i, { recursive: true });
      await Deno.writeTextFile(at + "/tools/a" + i + "/f.ts", "// x\n");
      await entry(
        lib,
        "e" + String(i).padStart(2, "0"),
        "name: e" + i + "\ndescription: an entry",
        "It cites `tools/a" + i + "/f.ts`.",
      );
    }
    await entry(
      lib,
      "hooks",
      "name: hooks\ndescription: a hook",
      "It cites `tools/hooks/pre-commit`.",
    );

    const res = await run(lib, at);
    const text = report(res);
    assertEquals(res.areas.length, 26);
    assert(text.includes("26 areas, and all of them are printed"), "the report says it is not cut");
    for (const [area] of res.areas) {
      assert(text.includes(area), area + " is missing from the report");
    }
    // THE SENTENCE, per prefix: 26 entries whose HOME is under tools/ is not the row `tools/` (25 of them);
    // the one under tools/hooks/ is the difference the old table could not say.
    // THE SENTENCE, per prefix: 26 entries whose HOME is under tools/ — and the row `tools/` above it
    // is none of them, because a sub-area is not the area. 25 sub-areas of one entry each is the shape
    // the top-20 slice used to cut, so the number of rows in the breakdown is asserted as well.
    assertEquals(res.prefixes.length, 1);
    assertEquals(res.prefixes[0][0], "tools/");
    assertEquals(res.prefixes[0][1], 26);
    assertEquals(res.prefixes[0][2].length, 26, "every sub-area is in the breakdown");
    assert(
      res.prefixes[0][2].some(([a, n]) => a === "tools/hooks/" && n === 1),
      "tools/hooks/ is one of them",
    );
    assert(
      text.includes("entries whose home is under tools/"),
      "the prefix block states the sentence the number is",
    );
  } finally {
    await Deno.remove(lib, { recursive: true });
    await Deno.remove(at, { recursive: true });
  }
});

Deno.test("report: what an entry is LISTED as is per file, and the folder is not the name", async () => {
  const lib = await scratchDir("inv-lib-");
  const at = await repo();
  try {
    // The real case: a folder holding BOTH entry names, each file listed under a name of its own — so "which
    // name is it listed as?" has two answers. (The pair is `README.md` + `AGENT.md` since 2026-11-08, card
    // `t20261108-193153-57a1`; before it the fixture wrote two files under the old pair of names.)
    await entry(
      lib,
      "cat2/folder-name",
      "name: driving-a-thing-in-a-rig\ndescription: the real one",
      "It cites `relay/peer/main.ts`.",
    );
    await entry(
      lib,
      "cat2/folder-name",
      "name: folder-name\ndescription: the second file",
      "It cites `relay/peer/main.ts`.",
      "AGENT.md",
    );
    await entry(lib, "cat2", "name: cat2\ndescription: the area", "It cites `loombot/web.ts`.");

    const inv = await inventory(lib, at);
    const e = inv.entries.find((x) => x.name === "cat2/folder-name")!;
    assertEquals(e.listed, [
      { file: "README.md", name: "driving-a-thing-in-a-rig" },
      { file: "AGENT.md", name: "folder-name" },
    ]);
    const text = report(await run(lib, at));
    assert(
      text.includes("is listed as `driving-a-thing-in-a-rig`"),
      "the README.md's name is printed",
    );
    assert(
      text.includes("<- NOT the folder's name"),
      "and which one is not the folder's is marked",
    );
  } finally {
    await Deno.remove(lib, { recursive: true });
    await Deno.remove(at, { recursive: true });
  }
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
