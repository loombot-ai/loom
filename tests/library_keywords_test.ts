// `keywords:` in an entry's front matter (card t20261107-041750-8f8c). THE FIELD'S JOB, stated so it cannot rot:
// `search` matches file TEXT literally, so RECALL was already complete; a keyword buys RANK — the reader's word is
// not the prose's word (presence / heartbeat / liveness / 心跳 are one subject, and an entry about presence says
// only the first), and the field is how the entry the word is ABOUT outranks one that merely mentions it.
//
// WHAT IS REFUSED IS ONLY INTERNAL REPETITION (owner's correction, 2026-11-07): a subject word MAY repeat the
// body's prose, and the entry's own `name` may not be copied. The stricter "a keyword must be a word the body does
// not use" never shipped and must not come back — it forbids the one thing the field is for.
//
// Six tests, one claim each:
//   1. THE PARSER        a YAML block list, a flow list and a comma-separated string all read as a list; no field,
//                        `[]` — and `frontMatter()` still answers the one-line fields exactly as it did.
//   2. THE WEIGHTS       name > keywords > description > body, shown with four entries that hold the word in ONE
//                        field each: the keyword-only entry lands ABOVE the entry that mentions it in its body.
//   3. ONLY A KEYWORD    delete the `keywords:` line and that entry's row is not in the result at all.
//   4. THE GUARD         a copy of the entry's own name and a word repeated inside the field are NAMED; a word the
//                        BODY already says passes, which is the correction this lane was asked for.
//   5. THE SHIPPED TREE  loom/library parses completely (by the predicate a commit runs), and 心跳 finds the
//                        presence entry.
//   6. ONE TOKEN         a CJK word is ONE token on both sides, so `search(["心跳"])` ranks the rows it finds; it
//                        returned them UNRANKED until the tokenizer fix (card t20261107-054120-c3f1).
//
//   deno test -A tests/library_keywords_test.ts
import { assert, assertEquals } from "@std/assert";
import { join } from "@std/path";
import { frontMatter, frontMatterList } from "../loom/front_matter.ts";
import {
  BUILTIN_DIR,
  frontMatterProblems,
  keywordProblems,
  libraryFrontMatterProblems,
} from "../loom/library.ts";
import { makeSearch, search, tokens } from "../loom/search.ts";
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
    await Deno.writeTextFile(join(d, "lib", folder, "README.md"), front + BODY + extraBody);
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
  const file = join(d, "lib", "kw-only", "README.md");
  const text = await Deno.readTextFile(file);
  await Deno.writeTextFile(file, text.replace("keywords: zebra\n", ""));
  const after = await run("zebra", { in: "lib" });
  assertEquals(after.files.filter((f) => f.lib?.name === "kw-only"), []);
  assertEquals(after.files.length, before.files.length - 1, "the other four still answer");
});

Deno.test("the guard is INTERNAL repetition only: a copy of the name and a word said twice are refused, a word the BODY already says is allowed", () => {
  // (b) A COPY OF THE ENTRY'S OWN `name`. It adds no rank at all — the name weighs 6, above every keyword, and
  // `search` matches the name's text anyway — so it is the one shape that looks like curation and does nothing.
  const copied = keywordProblems("relay-presence", ["relay-presence"]);
  assertEquals(copied.length, 1, copied.join("\n"));
  assert(copied[0].includes("relay-presence"), "it NAMES the copy: " + copied[0]);
  assertEquals(
    keywordProblems("Relay-Presence", ["relay-presence"]).length,
    1,
    "case does not save the copy",
  );
  // (a) THE SAME WORD TWICE INSIDE THE FIELD — trimmed, so a stray space does not hide it.
  const twice = keywordProblems("relay-presence", ["heartbeat", "Heartbeat ", "liveness"]);
  assertEquals(twice.length, 1, twice.join("\n"));
  assert(twice[0].includes("Heartbeat"), "and case does not save the second: " + twice[0]);
  // A WORD INSIDE THE NAME IS NOT THE NAME: `presence` is a word a reader types for this entry's subject, and the
  // name only spells it as a fragment — the ranking compares a keyword against the whole name, not its pieces.
  assertEquals(keywordProblems("relay-presence", ["presence", "heartbeat", "心跳"]), []);
  // AND THE LOOSENING ITSELF, which is the part the owner corrected: a subject word MAY repeat the entry's own
  // PROSE. That is what the field is for — the entry the word is ABOUT says it at weight 4, so it outranks an
  // entry that merely mentions it in passing at weight 1.
  const bodyMention = "---\nname: heartbeat-watch\ndescription: a zebra fact\nas_of: 2026-11-08\n" +
    "keywords: zebra, Heartbeat, 心跳\n---\n" +
    "this body says zebra and heartbeat\n";
  assertEquals(
    frontMatterProblems(bodyMention),
    [],
    "a keyword the body already says is allowed",
  );
  // THE SAME GUARDS through the check a commit runs: `frontMatterProblems` is what the pre-commit tool
  // (`tools/entry_front_matter.ts`) and the suite both call, so the guard cannot be a test nobody's commit meets.
  // A CASE-DIFFERING repeat, deliberately: an EXACT repeat is folded into one word by `frontMatterList` before
  // any guard can see it (which is also what stops BM25 counting it twice), so this is the shape that reaches
  // the guard — and it is the one that would have doubled the rank of a word said once.
  const bad = bodyMention.replace(
    "keywords: zebra, Heartbeat, 心跳",
    "keywords: zebra, Heartbeat, heartbeat, heartbeat-watch",
  );
  const problems = frontMatterProblems(bad);
  assertEquals(problems.length, 2, problems.join("\n"));
  assert(problems[0].toLowerCase().includes("heartbeat"), "the repeat is named: " + problems[0]);
  assert(problems[1].includes("heartbeat-watch"), "and the title copy is named: " + problems[1]);
  // MUTATION, which is what makes this a test and not a sentence: remove the two offenders ONE AT A TIME and the
  // problem goes with the word — the body mention survives both edits, because it was never the problem.
  assertEquals(
    frontMatterProblems(bad.replace(", Heartbeat, heartbeat, heartbeat-watch", "")),
    [],
  );
  assertEquals(
    frontMatterProblems(bad.replace(", heartbeat-watch", "")).length,
    1,
    "the repeat alone",
  );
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
  // A word ONLY `keywords:` gives this entry — its prose is English, and the reader's word here is CJK. (That the
  // prose also says `presence` and the entry carries `presence` is ALLOWED now, and is not what this looks at.)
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
  // AND IT WINS: two files in this tree do contain the word in PROSE — the root `README.md` and `AGENT.md` that
  // document the field — and the entry it belongs to outranks both, which is the whole of what a keyword buys.
  assert(
    r.files.slice(1).every((f) => (f.score ?? 0) < r.files[0].score!),
    "every other row scores lower",
  );
  // The same for another of its synonyms: 存活 reaches that entry and no other file in the tree.
  const alive = await search("存活", { in: BUILTIN_DIR });
  assertEquals(alive.files.map((f) => f.lib?.name), ["repeated-work"]);
});

Deno.test("one string is ONE token: a CJK keyword ranks the SAME through the literal and the word form", async () => {
  // MEASURED BEFORE THE FIX (card t20261107-054120-c3f1): `search("心跳")` ranked 5, 1, 1 and
  // `search(["心跳"])` returned the SAME rows UNRANKED — no `score`, path order. `tokens()` split on
  // `[^a-z0-9]+`, so a CJK word tokenized to `[]` on BOTH sides: the query's word list came back EMPTY (every
  // row scored 0, and `rankEntries` keeps only `score > 0`) and every document's CJK text was dropped from the
  // bag. The line matcher matches substrings, which is why the rows were still there — the two halves of one
  // search disagreed about what a word is.
  assertEquals(
    tokens("心跳"),
    ["心跳"],
    "a CJK word survives tokenizing WHOLE — no character splitting",
  );
  assertEquals(
    tokens("presence/心跳, 存活"),
    ["presence", "心跳", "存活"],
    "and a mixed line keeps every word",
  );
  const literal = await search("心跳", { in: BUILTIN_DIR });
  const words = await search(["心跳"], { in: BUILTIN_DIR });
  // The same FILES, which is the claim that can be exact: BM25 and occurrence-counting normalise differently, so
  // the scores themselves are not comparable — but a row that was scored at all is, and path order is not.
  assertEquals(
    words.files.map((f) => f.path).sort(),
    literal.files.map((f) => f.path).sort(),
    "both forms find the same files",
  );
  // Every ENTRY row: a plain file (an entry's detail file, `lib: null`) is never ranked by design, so it is
  // not the bug - the bug was entries coming back unranked.
  const entryRows = words.files.filter((f) => f.lib);
  assert(entryRows.length > 0, "the word reaches at least one entry");
  assert(
    entryRows.every((f) => (f.score ?? 0) > 0),
    "and every one of them RANKED, which is the bug",
  );
  assert(
    words.files.filter((f) => !f.lib).every((f) => f.score === undefined),
    "and a plain file is never ranked - the reason only entry rows are held to a score",
  );
  assertEquals(
    words.files[0].lib?.name,
    "repeated-work",
    "the presence entry, from the reader's word",
  );
  assert(
    words.files[0].hits.some((h) => h.text.startsWith("keywords:")),
    "on the keywords line itself",
  );
  // MUTATION, performed on the tokenizer's rule rather than on the source: every ASCII-only assumption the fix
  // left alone still holds, so the change is Unicode-aware and not a rewrite of what a token is.
  assertEquals(
    tokens("heartbeat liveness polling"),
    ["heartbeat", "livenes", "poll"],
    "still lowercased, still stemmed",
  );
  assertEquals(tokens("The a of and"), [], "the stop words are still dropped");
});

removeScratchAtEnd();
