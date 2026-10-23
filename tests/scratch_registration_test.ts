/**
 * NO TEST FILE MAKES A TEMP DIR WITHOUT THE FILE-END REMOVAL — the check that stops the 41st family.
 *
 * WHY. `tests/fixtures/scratch.ts` is a per-FILE registry: `scratchDir()` records the dir and one
 * `removeScratchAtEnd()` as the last line of the file removes it. That is a CONVENTION, and a convention
 * held only by the files somebody remembered to edit is how `$TMPDIR` reached 4,713 dead directories and
 * 6.1 GB (measured 2026-10-22): 476 call sites, not one removal. Two cards fixed 43 families by hand; a
 * hand-fixed family is one new test file away from being the exception again, and the person who adds it
 * has no reason to read this file.
 *
 * SO THE CONVENTION IS A TEST. Three invariants, each about the SHAPE of the tree rather than about a
 * fixture that has to be built first — the scan reads the sources as text and runs nothing:
 *
 *   1. no file under `tests/` calls `Deno.makeTempDir*`/`Deno.mkdtemp*` except the helper itself, so a dir
 *      cannot be made without passing the place that records it;
 *   2. every test file that reaches a `scratchDir` call — its own, or one in a fixture two modules away,
 *      because the registry belongs to the ISOLATE, not to the module — ends with `removeScratchAtEnd()`;
 *   3. the scan CATCHES a synthetic offender, so a green here is not a scanner that stopped reading.
 *
 * WHEN IT IS RED it prints the file, the line and the call, and the two lines to write — the list of
 * families is then this test's output, and nobody has to keep it in their head.
 */
import { assertEquals } from "@std/assert";
import { fromFileUrl, join } from "@std/path";
import { auditScratch } from "./fixtures/scratch_audit.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

/** This directory, from this file's own URL: the process cwd is shared by every test file. */
const TESTS = fromFileUrl(new URL(".", import.meta.url));

const HOW_TO_FIX = [
  "  A temp dir is made through the helper, so that the file that makes it removes it:",
  '      const workdir = await scratchDir("loom-family-");   // where Deno.makeTempDir is today',
  "      removeScratchAtEnd();                              // the LAST line of the file",
].join("\n");

Deno.test("the scan reads the whole tree, so a green here is not an empty walk", async () => {
  const audit = await auditScratch(TESTS);
  // A number, not a promise: the tree has ~240 sources, and a walk that finds ten is a broken walk.
  if (audit.scanned < 200) {
    throw new Error(
      `the scan read ${audit.scanned} files under ${TESTS}: it should read the tree`,
    );
  }
});

Deno.test("no file makes a temp dir except through fixtures/scratch.ts", async () => {
  const audit = await auditScratch(TESTS);
  assertEquals(
    audit.direct.map((d) => `${d.file}:${d.line}  ${d.call}`),
    [],
    `\n\n${
      audit.direct.map((d) => `  ${d.file}:${d.line}  ${d.call}`).join("\n")
    }\n\n${HOW_TO_FIX}\n`,
  );
});

Deno.test("every test file that makes a temp dir ends with removeScratchAtEnd()", async () => {
  const audit = await auditScratch(TESTS);
  assertEquals(
    audit.unregistered.map((u) => u.via ? `${u.file} (via ${u.via})` : u.file),
    [],
    `\n\n${
      audit.unregistered.map((u) =>
        `  ${u.file}: add removeScratchAtEnd() as its last line` +
        (u.via ? ` (the dir comes from ${u.via})` : "")
      ).join("\n")
    }\n\n${HOW_TO_FIX}\n`,
  );
});

Deno.test("the scan CATCHES a new family, so the guard is a guard", async () => {
  const root = await scratchDir("scratch-audit-");
  const dir = join(root, "tree");
  await Deno.mkdir(join(dir, "fixtures"), { recursive: true });
  // A family the way a person writes one: a dir in a test, and a dir in a fixture another file calls.
  await Deno.writeTextFile(
    join(dir, "new_family_test.ts"),
    [
      'Deno.test("new family", async () => {',
      '  const workdir = await Deno.makeTempDir({ prefix: "the-41st-" });',
      "  console.log(workdir);",
      "});",
      "",
    ].join("\n"),
  );
  await Deno.writeTextFile(
    join(dir, "fixtures", "makes.ts"),
    [
      'import { scratchDir } from "./scratch.ts";',
      'export const elsewhere = (): Promise<string> => scratchDir("through-a-fixture-");',
      "",
    ].join("\n"),
  );
  // The other half, and the case this check used to walk past: the dir is made in THIS file's own body.
  await Deno.writeTextFile(
    join(dir, "own_body_test.ts"),
    [
      'import { scratchDir } from "./fixtures/scratch.ts";',
      'Deno.test("makes its own", async () => {',
      '  await scratchDir("own-body-");',
      "});",
      "",
    ].join("\n"),
  );
  await Deno.writeTextFile(
    join(dir, "uses_the_fixture_test.ts"),
    [
      'import { elsewhere } from "./fixtures/makes.ts";',
      'Deno.test("uses it", async () => {',
      "  await elsewhere();",
      "});",
      "",
    ].join("\n"),
  );

  const audit = await auditScratch(dir);
  assertEquals(audit.scanned, 4);
  assertEquals(audit.direct.map((d) => `${d.file}:${d.line}`), [
    "new_family_test.ts:2",
  ]);
  // ONE CALLS THE HELPER ITSELF, ONE REACHES IT TWO MODULES AWAY: both are the registry's problem, because
  // the registry is the isolate's — and the first is the case this check used to walk past.
  assertEquals(audit.unregistered, [
    { file: "own_body_test.ts", via: "" },
    { file: "uses_the_fixture_test.ts", via: "fixtures/makes.ts" },
  ]);
});

removeScratchAtEnd();
