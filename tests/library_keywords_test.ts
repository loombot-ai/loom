// `keywords:` in an entry's front matter (card t20261107-041750-8f8c). THE FIELD'S JOB, stated so it cannot rot:
// `search` matches file TEXT literally, so RECALL was already complete; a keyword buys RANK and a SYNONYM — the
// reader's word is not the prose's word (presence / heartbeat / liveness / 心跳 are one subject, and an entry
// about presence says only the first). Its one real failure mode is a keyword copied from the title, which looks
// maintained and adds nothing — so that is a FAILING TEST, not a style note.
//
// Five tests, one claim each:
//   1. THE PARSER        a YAML block list, a flow list and a comma-separated string all read as a list; no field,
//                        `[]` — and `frontMatter()` still answers the one-line fields exactly as it did.
//   2. THE WEIGHTS       name > keywords > description > body, shown with four entries that hold the word in ONE
//                        field each: the keyword-only entry lands ABOVE the entry that mentions it in its body.
//   3. ONLY A KEYWORD    delete the `keywords:` line and that entry's row is not in the result at all.
//   4. THE GUARD         a keyword that repeats the entry's own name or description is NAMED — entry and word.
//   5. THE SHIPPED TREE  loom/library parses completely (by the predicate a commit runs), and 心跳 finds the
//                        presence entry.
//
//   deno test -A tests/library_keywords_test.ts
import { assert, assertEquals } from "@std/assert";
import { join } from "@std/path";
import { frontMatter, frontMatterList } from "../loom/front_matter.ts";
import {
  BUILTIN_DIR,
  frontMatterProblems,
  libraryFrontMatterProblems,
  redundantKeywords,
} from "../loom/library.ts";
import { makeSearch, search } from "../loom/search.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

/** A body with room for a word to be absent from it: an entry's ranking never has to lean on a short file. */
const BODY = "# Notes\n" +
  "this body is about something else entirely and says nothing of the kind, ".repeat(8) + "\n";

/**
 * FOUR entries that hold the word `zebra` in exactly ONE field each — so the FIELD is the only difference between
 * them — plus 24 that hold it nowhere, so a row has to RANK to be anywhere near the top of an answer.
 */
async function libraryFixture(): Promise<string> {
  const d = await Deno.realPath(await scratchDir("keywordsfx-"));
  const w = async (folder: string, front: string, extraBody = "") => {
    await Deno.mkdir(join(d, "lib", folder), { recursive: true });
    await Deno.writeTextFile(join(d, "lib", folder, "SKILL.md"), front + BODY + extraBody);
  };
  await w("name-only", "---\nname: zebra-notes\ndescription: nothing here\n---\n");
  await w("kw-only", "---\nname: kw-only\ndescription: nothing here\nkeywords: zebra\n---\n");
  await w("desc-only", "---\nname: desc-only\ndescription: a zebra fact\n---\n");
  await w(
    "body-only",
    "---\nname: body-only\ndescription: nothing here\n---\n",
    "zebra appears in this body\n",
  );
  for (let i = 0; i < 24; i++) {
    const n = String(i).padStart(2, "0");
    await w("f" + n, `---\nname: filler-${i}\ndescription: nothing here\n---\n`);
  }
  return d;
}

Deno.test("front matter: `keywords` reads as a LIST — a YAML block list, a flow list, a comma string — and [] when absent", () => {
  const block = "---\nname: e\ndescription: d\nkeywords:\n  - heartbeat\n  - 心跳\n---\nbody\n";
  assertEquals(frontMatterList(block, "keywords"), ["heartbeat", "心跳"]);
  const flow = '---\nname: e\ndescription: d\nkeywords: [heartbeat, "liveness", 心跳]\n---\nbody\n';
  assertEquals(frontMatterList(flow, "keywords"), ["heartbeat", "liveness", "心跳"]);
  const csv =
    "---\nname: e\ndescription: d\nkeywords: heartbeat, liveness, 心跳, 存活\n---\nbody\n";
  assertEquals(frontMatterList(csv, "keywords"), ["heartbeat", "liveness", "心跳", "存活"]);
  const none = "---\nname: e\ndescription: d\n---\nbody\n";
  assertEquals(
    frontMatterList(none, "keywords"),
    [],
    "an entry that omits the field is not changed by it",
  );
  assertEquals(frontMatterList("no front matter at all", "keywords"), []);
  // THE ONE-LINE READER IS UNCHANGED, and that is WHY the list needed its own: `frontMatter` answers a list with
  // `""` by design, so before `frontMatterList` the field was invisible in its commonest shape.
  assertEquals(frontMatter(block)?.keywords, "", "a YAML list is not one line");
  assertEquals(frontMatter(csv)?.keywords, "heartbeat, liveness, 心跳, 存活", "a comma string is");
  assertEquals(frontMatter(csv)?.name, "e");
  // A block that is NOT YAML comes back through the salvage reader, which keeps `[a, b]` as TEXT: still a list.
  const salvage =
    "---\nname: e\ndescription: a colon: here\nkeywords: [heartbeat, 心跳]\n---\nbody\n";
  assertEquals(frontMatterList(salvage, "keywords"), ["heartbeat", "心跳"]);
});

Deno.test("the weights: name > keywords > description > body — and a keyword outranks a mention in a body", async () => {
  const d = await libraryFixture();
  const run = makeSearch(Date.now, () => d);
  const r = await run("zebra", { in: "lib" });
  // (`name-only` is the FOLDER; the entry's `name` is what the row carries, and it is where the word sits.)
  assertEquals(r.files.map((f) => f.lib!.name), [
    "zebra-notes",
    "kw-only",
    "desc-only",
    "body-only",
  ]);
  // EXACT, because a literal counts occurrences — and an entry's BODY IS THE WHOLE FILE, so the entry whose NAME
  // holds the word carries it twice: once in the name (6) and once in the line that spells the name (1).
  assertEquals(r.files.map((f) => f.score), [7, 5, 4, 1], "6+1, 4+1, 3+1, and a body alone");
  // THE REQUIREMENT, said the way the card says it: the entry found ONLY by a keyword comes back above the one
  // that merely mentions the word in its body.
  assert(
    r.files.findIndex((f) => f.lib!.name === "kw-only") <
      r.files.findIndex((f) => f.lib!.name === "body-only"),
    "a keyword outranks a body mention",
  );
  // The array form ranks the SAME way: BM25 repeats each field's tokens by those weights, and the same four come
  // back in the same order (its scores are not compared — BM25 normalises by document length).
  const words = await run(["zebra"], { in: "lib" });
  assertEquals(words.files.map((f) => f.lib!.name), [
    "zebra-notes",
    "kw-only",
    "desc-only",
    "body-only",
  ]);
  // And the keyword row's only matching LINE is the front-matter line, which is the only place the word exists.
  const kw = words.files.find((f) => f.lib!.name === "kw-only")!;
  assertEquals(kw.hits.map((h) => h.text), ["keywords: zebra"]);
});

Deno.test("a keyword is the ONLY thing that finds the entry: delete the line and the row is not there at all", async () => {
  const d = await libraryFixture();
  const run = makeSearch(Date.now, () => d);
  const before = await run("zebra", { in: "lib" });
  assert(
    before.files.some((f) => f.lib?.name === "kw-only"),
    "the keyword puts the entry in the answer",
  );
  // THE MUTATION, performed on the fixture rather than on the source: the same entry, one line shorter. Nothing
  // else in that file says the word, so the field IS what the row needed.
  const file = join(d, "lib", "kw-only", "SKILL.md");
  const text = await Deno.readTextFile(file);
  await Deno.writeTextFile(file, text.replace("keywords: zebra\n", ""));
  const after = await run("zebra", { in: "lib" });
  assertEquals(after.files.filter((f) => f.lib?.name === "kw-only"), []);
  assertEquals(after.files.length, before.files.length - 1, "the other four still answer");
});

Deno.test("the guard: a keyword that repeats the entry's own name or description is named — entry and word", () => {
  // The predicate: case-insensitively, as a substring, and a synonym the prose does not use is left alone.
  assertEquals(
    redundantKeywords("relay-presence", "the measured round trip", ["heartbeat", "Presence"]),
    [
      "Presence",
    ],
  );
  assertEquals(
    redundantKeywords("relay-presence", "the measured round trip", [
      "heartbeat",
      "liveness",
      "心跳",
    ]),
    [],
  );
  // THE SAME RULE through the check a commit runs: `frontMatterProblems` is what the pre-commit tool
  // (`tools/entry_front_matter.ts`) and the suite both call, so the guard cannot be a test nobody's commit meets.
  const bad =
    "---\nname: heartbeat-watch\ndescription: a zebra fact\nkeywords: zebra, Heartbeat, 心跳\n---\nbody\n";
  const problems = frontMatterProblems(bad, "SKILL.md");
  assertEquals(problems.length, 2, problems.join("\n"));
  assert(problems[0].includes("zebra"), "it NAMES the copy: " + problems[0]);
  assert(problems[1].includes("Heartbeat"), "and case does not save the second: " + problems[1]);
  // MUTATION: the same entry, with the two copies replaced by the synonym the author should have written.
  const good = bad.replace("keywords: zebra, Heartbeat, 心跳", "keywords: 心跳");
  assertEquals(frontMatterProblems(good, "SKILL.md"), [], "a word the prose does not use passes");
});

Deno.test("the shipped library parses completely, and 心跳 finds the presence entry", async () => {
  // EVERY entry file in loom/library, judged by the predicate a commit runs — the walk is the same one
  // `tools/entry_front_matter.ts` uses, so a red here is a commit that would be refused.
  const scan = libraryFrontMatterProblems([BUILTIN_DIR]);
  assert(scan.checked.length >= 20, `the walk read ${scan.checked.length} entry files`);
  assertEquals(
    scan.problems,
    [],
    "no field lost, no block unparseable, no keyword copying its own title",
  );
  // A word the presence entry's PROSE does not use, and that only `keywords:` gives it.
  const r = await search("心跳", { in: BUILTIN_DIR });
  assertEquals(
    r.files[0]?.lib?.name,
    "repeated-work",
    "the presence-shaped entry, found from the reader's word",
  );
  assert((r.files[0].score ?? 0) > 0, "and RANKED, which is what the field buys");
  assert(
    r.files[0].hits.some((h) => h.text.startsWith("keywords:")),
    "the hit is the keywords line itself",
  );
  // AND IT WINS: two files in this tree do contain the word in PROSE — the root `SKILL.md` and `AGENT.md` that
  // document the field — and the entry it belongs to outranks both, which is the whole of what a keyword buys.
  assert(
    r.files.slice(1).every((f) => (f.score ?? 0) < r.files[0].score!),
    "every other row scores lower",
  );
  // The same for another of its synonyms: 存活 reaches that entry and no other file in the tree.
  const alive = await search("存活", { in: BUILTIN_DIR });
  assertEquals(alive.files.map((f) => f.lib?.name), ["repeated-work"]);
});

removeScratchAtEnd();
