/**
 * THE RETIRED ENTRY-FILE GATE'S OWN TESTS — and `03` is the point: the name is PUT BACK and the gate reds.
 *
 * A gate that is only ever green on the tree has proved nothing about that tree, so the scanner is run over a
 * scratch tree holding a planted name — as a FILE NAME (the half-renamed folder, which is the silent failure)
 * and inside a LINE (a doc or a comment that tells the next agent to write the old file). `04` pins the
 * exclusions that make the green mean something: a task board's records and a changelog are NOT this tree's
 * claims, while `deno.lock` and the gym fixtures ARE.
 */
import { assert, assertEquals } from "@std/assert";
import { join } from "@std/path";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";
import {
  defaultInput,
  HQ_SKIP,
  LOOM_SKIP,
  report,
  RETIRED_ENTRY_FILES,
  runGate,
  type ScanResult,
  scanTree,
  undatedEntries,
} from "../tools/entry_file_gate.ts";

/** The repository root, from this file's own place. */
const ROOT = join(import.meta.dirname!, "..");

/** The two retired names the GATE assembles — never written out in this file either. */
const [OLD_A, OLD_B] = RETIRED_ENTRY_FILES;

/** One scratch scan as the shape `report` prints, so a red in here reads like the red the command prints. */
function asResult(scan: ScanResult) {
  return {
    hits: scan.hits.map((h) => ({ ...h, where: scan.root })),
    libraries: [],
  };
}

Deno.test("01 the loom tree names no retired entry file", async () => {
  const result = await scanTree({ root: ROOT, skip: LOOM_SKIP });
  assertEquals(
    result.hits,
    [],
    report(asResult(result)),
  );
  // A green on an empty list is not a green: the scan has to have READ something.
  assert(result.scanned.length > 500, `only ${result.scanned.length} files were read`);
  // AND THE SENTINELS THE SKIP RULES EXIST FOR are read, so an exclusion asserted in 04 cannot be a fiction.
  assert(result.scanned.includes("deno.json"), "deno.json is this tree's own text");
  assert(
    result.scanned.some((f) => f.startsWith("tasks/skill-") && f.endsWith("Dockerfile")),
    "the gym fixtures are this tree's own text - a task copying an entry file has to keep working",
  );
});

Deno.test({
  name:
    "02 loom-hq names no retired entry file either (IGNORED when loom-hq is not on this machine)",
  ignore: (await defaultInput(ROOT)).hq === null,
  fn: async () => {
    const input = await defaultInput(ROOT);
    assert(input.hq !== null, "runGate was told where loom-hq is");
    const result = await scanTree({ root: input.hq!, skip: HQ_SKIP });
    assertEquals(
      result.hits,
      [],
      report(asResult(result)),
    );
    assert(result.scanned.length > 100, `only ${result.scanned.length} files were read`);
  },
});

Deno.test("03 a planted retired name is caught — as a file NAME and inside a LINE", async () => {
  const dir = await Deno.realPath(await scratchDir("entry-gate-"));
  try {
    await Deno.mkdir(join(dir, "half-renamed"));
    await Deno.writeTextFile(
      join(dir, "half-renamed", OLD_A),
      "---\nname: half\ndescription: Read when testing the gate\n---\n\nbody\n",
    );
    await Deno.mkdir(join(dir, "a-folder"));
    await Deno.writeTextFile(
      join(dir, "a-folder", "README.md"),
      "---\nname: a\ndescription: Read when testing the gate\n---\n\nsee `x/" + OLD_B +
        "` for the rest\n",
    );
    const result = await scanTree({ root: dir, skip: LOOM_SKIP });
    const byName = result.hits.find((h) => h.line === 0);
    assert(
      byName,
      "a FILE named " + OLD_A + " is the half-renamed folder, and it is a hit: " +
        JSON.stringify(result.hits),
    );
    assertEquals(byName!.file, "half-renamed/" + OLD_A);
    const byLine = result.hits.find((h) => h.line > 0);
    assert(byLine, "a LINE naming " + OLD_B + " is a hit too");
    assertEquals(byLine!.file, "a-folder/README.md");
    assertEquals(byLine!.line, 6);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("04 the exclusions are the stated ones, and the records are not this tree's claims", async () => {
  const dir = await Deno.realPath(await scratchDir("entry-gate-skip-"));
  try {
    // A record (the changelog) and a captured log are passed over; a lock file is NOT.
    await Deno.writeTextFile(
      join(dir, "CHANGELOG.md"),
      "- 2026-10-01: the " + OLD_A + " file, renamed\n",
    );
    await Deno.writeTextFile(join(dir, "build.log"), OLD_B + " printed by a rig\n");
    await Deno.writeTextFile(join(dir, "deno.lock"), OLD_A + " in a specifier\n");
    await Deno.mkdir(join(dir, ".git"));
    await Deno.writeTextFile(join(dir, ".git", "COMMIT_EDITMSG"), OLD_A + " in a commit message\n");
    const result = await scanTree({ root: dir, skip: LOOM_SKIP });
    const files = result.hits.map((h) => h.file);
    assert(files.includes("deno.lock"), "a lock file holds specifiers, so it IS read");
    assert(
      !files.includes("CHANGELOG.md"),
      "the record of what shipped is not a claim about today",
    );
    assert(!files.includes("build.log"), "a captured log is a record of a run");
    assert(!files.some((f) => f.startsWith(".git/")), "git history is the record of what was");
    assertEquals(result.logs, 1, "the log was passed over, not silently missed");
    // AND loom-hq's own list skips the BOARD, for the reason it states: a card quotes a person.
    assert(
      HQ_SKIP.some((s) => s.path === "board"),
      "the board is a record, and it is named as one",
    );
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("05 as_of is required of EVERY entry file, and probes are not judged", async () => {
  const dir = await Deno.realPath(await scratchDir("entry-gate-dated-"));
  try {
    const write = (rel: string, body: string) => {
      Deno.mkdirSync(join(dir, rel, ".."), { recursive: true });
      Deno.writeTextFileSync(join(dir, rel), body);
      return join(dir, rel);
    };
    write(
      "dated/README.md",
      "---\nname: dated\ndescription: Read when d\nas_of: 2026-11-08\n---\n",
    );
    write("undated/README.md", "---\nname: undated\ndescription: Read when u\n---\n");
    write("undated-beside-code/AGENT.md", "---\nname: x\ndescription: Read before c\n---\n");
    write(
      "entry/probes/README.md",
      "---\nname: probe\ndescription: not a rule anybody enforces\n---\n",
    );
    const r = undatedEntries(dir);
    assertEquals(r.checked, 3, "one README, one README and one AGENT.md: probes are not judged");
    assertEquals(
      r.undated.map((u) => u.file).sort(),
      ["AGENT.md", "README.md"],
      "an undated entry file is named, and the rule reads no file name to decide it",
    );
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be the
// LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.

Deno.test("06 the whole gate is green on this machine, and says what it read", async () => {
  const input = await defaultInput(ROOT);
  const result = await runGate(input);
  assertEquals(report(result), "", "the gate's own report is what a red prints");
  assert(result.libraries.length >= 1, "the system library is always a root");
  const judged = result.libraries.reduce((n, l) => n + l.checked, 0);
  assert(judged > 20, `only ${judged} entry files were judged`);
  console.log(
    "entry-file gate read " +
      result.scannedPerTree.map((s) => s.root + " (" + s.scanned + ")").join(", ") +
      "; " + judged + " entry file(s) judged",
  );
});

removeScratchAtEnd();
