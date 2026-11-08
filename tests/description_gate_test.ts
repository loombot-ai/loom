/**
 * THE DESCRIPTION GATE'S OWN TESTS — the rule in three shapes, a title refused, and the tree.
 *
 * The rule is the load-bearing thing here, so `01` states it case by case rather than quoting one example:
 * an English trigger (the verb first), a Chinese opening, and a Chinese clause that ENDS in the reading verb
 * — which is the same sentence in the other word order, not a looser rule. `02` is the failure the gate
 * exists for: a title, a status word, a summary of the contents. `03` is the tree: green, with the count and
 * the two folders it did not judge printed beside it, because a rule that passes without saying what it
 * looked at is a rule nobody can check.
 */
import { assert, assertEquals } from "@std/assert";
import { join } from "@std/path";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";
import { BUILTIN_DIR, libraryRoots, userLibrary } from "../loom/library.ts";
import {
  readsAsWhenToRead,
  report,
  scanDescriptions,
  triggerShape,
} from "../tools/description_gate.ts";

Deno.test("01 the rule in its three shapes, and one case per shape", () => {
  const passes = [
    "Read when a test comes back green and you are about to act on it",
    "Read BEFORE writing or trusting any test whose subject is a constraint the BROWSER applies",
    "Read after deploying the homepage, before checking that the new bytes are live",
    "Read at the start of any multi-step task",
    "Read right after a rename lands, so the old name is not copied forward",
    "Read this first: it is the shortest entry in the library",
    "什么时候该读——你要检查/修改 loom 的数学公式渲染",
    "读它之前先知道这条：门贵在哪",
    "先读这条，再看代码",
    "负载下门红了、要判断它是真是假时读 —— 重跑的单位必须是整个文件",
    "在把「名字被占了」当成结论告诉他之前读它 —— 那次是我读错了",
    "磁盘满（或快满）时读 —— loom 会因为一次写失败而整个退出",
  ];
  for (const d of passes) {
    assert(readsAsWhenToRead(d), "this reads as when-to-read and must pass: " + d);
  }
  // ONE CASE PER SHAPE, so a shape that stopped matching is named rather than merely counted.
  assertEquals(triggerShape(passes[0]), "(a) opens with the verb Read");
  assertEquals(triggerShape(passes[6]), "(b) a Chinese opening: 读…, 什么时候该读…, 先读…");
  assertEquals(triggerShape(passes[9]), "(c) a Chinese trigger clause ending in the reading verb");
});

Deno.test("02 a title, a status word and a summary select nothing, and are refused", () => {
  const fails = [
    "How to prove a browser-enforced policy instead of asserting it from the server",
    "Writing the .ts file that `loadTools(name, path)` loads",
    "Waiting, polling, and work that has to happen more than once",
    "Facts about this Mac as a container host",
    "RETIRED SUBJECT - the note and the write mark this explains were deleted 2026-10-20",
    "FIXED 2026-10-18 - the edge document is built from the page entry",
    "Measured facts about driving Chrome over CDP to catch a refused navigation",
    // A verb that merely STARTS with the same letters is not the trigger: `Ready`, `Reading`.
    "Reading the code before you change it",
    "Ready-made recipes for the loom CLI",
  ];
  for (const d of fails) {
    assert(!readsAsWhenToRead(d), "this says what the entry IS, not when to read it: " + d);
  }
});

Deno.test("03 the tree: every description says when to read it, and the count is printed", () => {
  const roots = libraryRoots(BUILTIN_DIR, userLibrary(undefined));
  const scan = scanDescriptions(roots);
  assertEquals(scan.refused.map((r) => r.path + "\n    " + r.description), [], report(scan));
  // A CLEAN VERDICT FROM AN EMPTY SCAN IS NOT A CLEAN VERDICT.
  assert(scan.judged > 20, `only ${scan.judged} entry file(s) were judged`);
  console.log(
    "description gate: " + scan.judged + " judged, all passing; not judged: " +
      scan.skipped.join(", "),
  );
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be the
// LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.

Deno.test("04 probes and the retirement folder are not judged, and nothing else is exempt", async () => {
  const dir = await Deno.realPath(await scratchDir("desc-gate-"));
  try {
    const write = (rel: string, d: string) => {
      Deno.mkdirSync(join(dir, rel, ".."), { recursive: true });
      Deno.writeTextFileSync(
        join(dir, rel),
        "---\nname: x\ndescription: " + JSON.stringify(d) + "\nas_of: 2026-11-08\n---\n",
      );
    };
    write("good/README.md", "Read when the gate is being tested");
    write("bad/README.md", "A title, not a trigger");
    write("entry/probes/README.md", "not a rule anybody enforces");
    write("_removed/old/README.md", "REMOVED 2026-10-20, out of circulation");
    const scan = scanDescriptions([dir]);
    assertEquals(
      scan.judged,
      2,
      "the good one and the bad one: probes and _removed are not entries here",
    );
    assertEquals(scan.refused.map((r) => r.path.split("/").slice(-2).join("/")), ["bad/README.md"]);
    assertEquals(scan.skipped, ["_removed", "probes"]);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

removeScratchAtEnd();
