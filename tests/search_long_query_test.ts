// The entry ranking for a LONG word query (`LONG_QUERY` in loom/search.ts): a pasted task text or a chat transcript
// is ranked on the entries' front matter with the query cut to its first and last words, and a short query — what
// an agent types — is ranked exactly as before. The failure this pins was measured on MultiChallenge-style tasks
// (write the next reply in a conversation): the whole transcript as the query put a long, chatty how-to entry first
// for 30 of 30 tasks instead of the entry whose description is about continuing a conversation.
//   deno test -A tests/search_long_query_test.ts < /dev/null
import { assertEquals } from "@std/assert";
import { join } from "@std/path";
import { LONG_QUERY, makeSearch } from "../loom/search.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

const CHAT =
  "I enjoyed this fantasy novel and my book club wants another one, can you recommend something " +
  "with a strong heroine, magic, a little romance, and a world that feels real? I liked the last one you said.";

async function library(): Promise<string> {
  const d = await Deno.realPath(await scratchDir("searchlong-"));
  const put = async (name: string, description: string, body: string) => {
    await Deno.mkdir(join(d, name), { recursive: true });
    await Deno.writeTextFile(
      join(d, name, "README.md"),
      `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n\n${body}\n`,
    );
  };
  await put(
    "continuing-a-conversation",
    "Read first when the task is to write the next assistant reply in a chat conversation - keep earlier " +
      "instructions, use facts the user gave earlier, stay consistent with your own earlier replies.",
    "A short checklist.",
  );
  // Long and chatty: its body shares the transcript's everyday words, its description has nothing to do with it.
  await put(
    "building-a-web-page",
    "Read before building a web page with an agent behind it.",
    Array(150).fill(`The user said: "${CHAT}" and the page replied with a message.`).join("\n"),
  );
  await put(
    "pdf-tables",
    "Read when a table in a PDF has to become text.",
    "Use a text extractor.",
  );
  return d;
}

function entries(r: { files: { lib: { name: string } | null; score?: number }[] }): string[] {
  return r.files.filter((f) => f.lib && f.score !== undefined).map((f) => f.lib!.name);
}

const transcript = (turns: number) =>
  "# Continue a conversation: write your next assistant reply to the chat\n\n" +
  Array.from(
    { length: turns },
    (_, i) => `### Turn ${i + 1}: User\n\n${CHAT}\n\n### Assistant (you)\n\nHere are three books.`,
  )
    .join("\n\n") +
  "\n\n## How to answer\n\nSave your next reply to the conversation in /app/response.md.";

Deno.test("long chat-transcript query: the entry ABOUT continuing a conversation ranks first, not the long chatty body", async () => {
  const d = await library();
  const search = makeSearch();
  const words = transcript(12).split(/\s+/);
  const r = await search(words, { in: d, files: "**/README.md" });
  assertEquals(entries(r)[0], "continuing-a-conversation");
});

Deno.test("a short query is ranked as before: a word only in an entry's BODY still finds it", async () => {
  const d = await library();
  const search = makeSearch();
  // 'heroine' is in building-a-web-page's body and in no front matter; a 2-word query is far below LONG_QUERY.
  const r = await search(["heroine", "romance"], { in: d, files: "**/README.md" });
  assertEquals(entries(r), ["building-a-web-page"]);
});

Deno.test("a long query is cut to its first and last words: what sits only in the middle does not rank", async () => {
  const d = await library();
  const search = makeSearch();
  const filler = (n: number) => Array.from({ length: n }, (_, i) => `filler${i}`);
  const k = LONG_QUERY.keepWords;
  // 'table', 'pdf', 'text' only in the middle of a query far longer than the kept head and tail.
  const middle = [...filler(k), "pdf", "table", "text", ...filler(k).map((w) => w + "x")];
  assertEquals(entries(await search(middle, { in: d, files: "**/README.md" })), []);
  // The same words at the START are inside the kept head, and rank the entry.
  const start = ["pdf", "table", "text", ...filler(2 * k)];
  assertEquals(entries(await search(start, { in: d, files: "**/README.md" }))[0], "pdf-tables");
});

removeScratchAtEnd();
