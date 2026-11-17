/**
 * THE SYSTEM LIBRARY'S COORDINATE GATE'S OWN TESTS — and `02` is the point: a card id is PUT BACK into a
 * clean entry and the gate reds.
 *
 * A gate that is only ever green on the tree has proved nothing about that tree, so every rule here is
 * exercised on a SCRATCH root that the test plants: a card id in a clean entry (02), one entry per kind
 * and two kinds on ONE line (03), an exempt entry that may carry them and is counted rather than read
 * (04), and the files a reader never sees — a retired entry, an editor's junk, a binary, a generated
 * bundle (05). `06` pins the message, because a red whose text does not say which of the two answers is
 * the one that keeps the knowledge is a red that gets "fixed" by deleting the entry.
 */
import { assert, assertEquals } from "@std/assert";
import { join } from "@std/path";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";
import {
  COORDINATES,
  MAX_BYTES,
  report,
  scanLibrary,
  scanSystemSource,
  summary,
  SYSTEM_DOCUMENTATION,
} from "../tools/system_library_gate.ts";
// NO `ROOT` CONSTANT ANY MORE: the gate's own command judges the SOURCE (`scanSystemSource`: this repo's
// folders plus the pinned entries in the cache), so a test that resolved `BUILTIN_DIR` itself would be
// testing the copy the build writes rather than the tree a publish carries.

/** The six, written out HERE as well: a list that only the gate holds is a list a mistake can shrink. */
const DOCUMENTED = [
  "building-a-loom-app",
  "file-viewer",
  "loom-itself",
  "modes-in-loom",
  "task-board",
  "writing-a-tool-module",
];

/** One file in a scratch root, its directories made for it. */
async function plant(dir: string, relative: string, body: string | Uint8Array): Promise<void> {
  await Deno.mkdir(join(dir, relative, ".."), { recursive: true });
  if (typeof body === "string") await Deno.writeTextFile(join(dir, relative), body);
  else await Deno.writeFile(join(dir, relative), body);
}

/** A clean entry's file: front matter a reader can select on, and a body carrying no coordinate. */
const CLEAN =
  "---\nname: clean-entry\ndescription: Read when testing the gate\nas_of: 2026-11-16\n---\n" +
  "\nA body that names no coordinate, so it is the one a coordinate is put back into.\n";

Deno.test("01 the system library carries no coordinate", async () => {
  // THE SOURCE, which since 2026-11-11 is two roots: this repo's folders and the pinned entries in the cache.
  // The copy in `loom/library/` is a build's output, so scanning THAT would clear the output of the thing
  // the gate exists to judge.
  const result = await scanSystemSource();
  assertEquals(result.hits, [], report(result));
  // A green on an empty scan is not a green: the walk has to have READ the tree.
  assert(result.scanned.length > 20, `only ${result.scanned.length} files were read`);
  // AND THE ROOT'S OWN TWO FILES ARE JUDGED — the first thing a reader of the published tree opens.
  assert(result.scanned.includes("README.md"), "the system root's README is judged");
  assert(result.scanned.includes("AGENT.md"), "the system root's AGENT.md is judged");
  // The six are exempt and they are EXACTLY the six: a seventh would be a decision nobody made.
  assertEquals(result.exempt.map((e) => e.name).sort(), [...DOCUMENTED].sort());
  const exempt = new Set(result.exempt.map((e) => e.name));
  const judged = result.entries.filter((e) => !exempt.has(e));
  assertEquals(
    judged.length,
    result.entries.length - DOCUMENTED.length,
    "every entry is either judged or exempt, and the counts add up",
  );
  assert(
    judged.includes("a-raised-timeout-is-a-postponed-failure"),
    "the entry that was rewritten is JUDGED, not exempt: its lesson is universal",
  );
  assert(
    result.scanned.length > result.entries.length,
    "an entry's own code is read, not only its README",
  );
  for (const name of DOCUMENTED) {
    assert(
      result.entries.includes(name),
      `${name} is exempt but is not an entry any more - an exemption for a folder that is gone`,
    );
  }
  console.log(summary(result));
});

Deno.test("02 a card id PUT BACK into a clean entry is caught", async () => {
  const dir = await Deno.realPath(await scratchDir("system-library-gate-mutant-"));
  await plant(dir, "clean-entry/README.md", CLEAN);
  assertEquals(
    (await scanLibrary(dir)).hits,
    [],
    "the planted entry is clean, so the mutant is the only difference",
  );
  await plant(
    dir,
    "clean-entry/README.md",
    CLEAN + "\nMeasured on one tree, nine days apart (card t20260919-000143-f36c).\n",
  );
  const after = await scanLibrary(dir);
  assertEquals(after.hits.length, 1, JSON.stringify(after.hits));
  assertEquals(after.hits[0].coordinate, "card-id");
  assertEquals(after.hits[0].file, "clean-entry/README.md");
  assertEquals(after.hits[0].line, 9, "the line the id was put on");
  assert(
    report(after).includes("clean-entry/README.md:9"),
    "the red names the place to fix: " + report(after),
  );
});

Deno.test("03 every kind is caught, and two on ONE line are both reported", async () => {
  const dir = await Deno.realPath(await scratchDir("system-library-gate-kinds-"));
  await plant(dir, "card-id/README.md", CLEAN + "\n(card t20260919-000143-f36c)\n");
  await plant(
    dir,
    "home-path/README.md",
    CLEAN + "\nthe cache under /Users/someone/Library/Caches\n",
  );
  await plant(
    dir,
    "internal-repo/README.md",
    CLEAN + "\nfrom loom-hq, where four apps measured it\n",
  );
  await plant(
    dir,
    "internal-app/README.md",
    CLEAN + "\nit mirrors apps/loom-account/src/clients.ts\n",
  );
  const r = await scanLibrary(dir);
  assertEquals(
    [...new Set(r.hits.map((h) => h.coordinate))].sort(),
    COORDINATES.map((c) => c.name).sort(),
    "all four are found: " + JSON.stringify(r.hits),
  );
  // ONE LINE, THREE KINDS. Reporting only the first would let a fix remove one and look green.
  await plant(
    dir,
    "mixed/README.md",
    CLEAN + "\nthe checkout lives in /Users/someone/loom-hq at apps/loom-viewer/build.ts\n",
  );
  const mixed = (await scanLibrary(dir)).hits.filter((h) => h.file === "mixed/README.md");
  assertEquals(mixed.map((h) => h.coordinate).sort(), [
    "home-path",
    "internal-app",
    "internal-repo",
  ]);
  assertEquals(new Set(mixed.map((h) => h.line)).size, 1, "three hits on the same line");
});

Deno.test("04 the six documentation entries are exempt, and each exemption says why", async () => {
  assertEquals(
    SYSTEM_DOCUMENTATION.map((d) => d.name).sort(),
    [...DOCUMENTED].sort(),
    "the exemption list is the six documentation entries and nothing else",
  );
  for (const d of SYSTEM_DOCUMENTATION) {
    assert(
      d.why.trim().length > 20,
      `${d.name} is exempt with no reason: a reason is what makes an exemption a claim rather than a ` +
        "carve-out, and a carve-out is where the coordinate comes back",
    );
  }
  const dir = await Deno.realPath(await scratchDir("system-library-gate-documented-"));
  const entry = SYSTEM_DOCUMENTATION[0].name;
  await plant(
    dir,
    entry + "/README.md",
    CLEAN + "\nsee apps/loom-viewer and (card t20260919-000143-f36c)\n",
  );
  await plant(dir, entry + "/code.ts", "// from loom-hq: the same build step\n");
  const r = await scanLibrary(dir);
  assertEquals(
    r.hits,
    [],
    "a documented entry's coordinates are its subject, not a leak: " +
      JSON.stringify(r.hits),
  );
  const counted = r.exempt.find((e) => e.name === entry);
  assert(
    counted,
    "an exempt entry is NAMED in the result, so a green can print what it did not read",
  );
  assertEquals(counted!.files, 2, "its own code is counted too - the exemption covers the folder");
  assert(r.scanned.length === 0, "nothing inside an exempt entry is read");
});

Deno.test("05 what is not read, and each for its own reason", async () => {
  const dir = await Deno.realPath(await scratchDir("system-library-gate-skip-"));
  await plant(dir, "clean-entry/README.md", CLEAN);
  await plant(
    dir,
    "_removed/retired-entry/README.md",
    CLEAN + "\n(card t20260919-000143-f36c) in a retired entry, which no reader reads\n",
  );
  await plant(dir, ".git/config", "url = /Users/someone/loom-hq\n");
  await plant(
    dir,
    "clean-entry/blob.bin",
    new Uint8Array([0x74, 0x32, 0x30, 0x00, 0x2f, 0x55, 0x73, 0x65, 0x72, 0x73, 0x2f]),
  );
  await plant(dir, "clean-entry/huge.txt", "t20260919-000143-f36c\n".padEnd(MAX_BYTES + 1, "x"));
  const r = await scanLibrary(dir);
  assertEquals(r.hits, [], "none of the four is text a reader of the product is handed");
  assertEquals(r.binaries, 1, "a binary is counted, so an unread file is never a cleared one");
  assertEquals(r.large, 1, "a generated bundle is counted too");
  assert(
    r.skippedDirs.includes("_removed"),
    "a retired entry is read by no reader: " +
      JSON.stringify(r.skippedDirs),
  );
  assert(
    r.skippedDirs.includes(".git"),
    "an editor's junk and git's own history are not this tree",
  );
  assert(
    !r.scanned.some((f) => f.includes("blob.bin") || f.includes("huge.txt")),
    "neither unread file is listed as read",
  );
  assertEquals(r.scanned, ["clean-entry/README.md"]);
});

Deno.test("06 the red says what to do, and there is nothing to say when it is green", async () => {
  const dir = await Deno.realPath(await scratchDir("system-library-gate-message-"));
  await plant(dir, "leaky/README.md", CLEAN + "\n(card t20260919-000143-f36c)\n");
  const text = report(await scanLibrary(dir));
  assert(text.includes("TAKE THE COORDINATE OUT"), "the first answer keeps the knowledge: " + text);
  assert(
    text.includes("MOVE THE ENTRY OUT"),
    "the second answer is a move, never a delete: " + text,
  );
  assert(text.includes("~/.loom/library"), "and it says where a move goes: " + text);
  for (const c of COORDINATES) {
    assert(text.includes(c.name), `${c.name} is named in the message`);
    assert(text.includes(c.cure), `${c.name} carries its own cure`);
  }
  assertEquals(
    report({ ...(await scanLibrary(dir)), hits: [] }),
    "",
    "a green prints no failure text",
  );
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file.

removeScratchAtEnd();
