// The OpenAI adapter, offline: shape only, no network.
//
// Every case here is a 400 from a real endpoint and invisible to a scripted test, which is why this
// file did not exist for so long — `openai.ts` passed the transcript through as `messages as never`,
// so nothing type-checked it and nothing exercised it.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { join } from "@std/path";
import { imageBlock } from "../loom/blocks.ts";
import { toMessages } from "../loom/providers/openai.ts";
import { OPENAI_LIMITS } from "../loom/providers/attachment_limits.ts";
import { js, run } from "./rollout_fixtures.ts";
import { removeScratchAtEnd } from "./fixtures/scratch.ts";

Deno.test("openai: a block-array user message becomes text + image_url parts", () => {
  // An exec's output and a handoff both carry `ContentBlock[]`, not a string. loom's image block is
  // `{type:"image", media_type, data}`; OpenAI wants a data URI under `image_url`, so the raw block is
  // rejected outright — and a returned `read()` Attachment is the whole vision path.
  const out = toMessages([
    {
      role: "user",
      content: [
        { type: "text", text: "[loom] repl:default" },
        { type: "image", media_type: "image/png", data: "AAAA" },
      ],
    },
  ]);
  assertEquals(out.length, 1);
  assertEquals(out[0].content[0], { type: "text", text: "[loom] repl:default" });
  assertEquals(out[0].content[1], {
    type: "image_url",
    image_url: { url: "data:image/png;base64,AAAA" },
  });
});

Deno.test("openai: a plain user message stays a STRING, not a one-element array", () => {
  // UNVERIFIED, and pinned only so the choice does not drift silently: both `string` and a parts
  // array are legal per OpenAI's own types. The belief is that small compatible servers prefer the
  // string. Never measured — see the header of `openai.ts`.
  const out = toMessages([{ role: "user", content: "go" }]);
  assertEquals(out[0], { role: "user", content: "go" });
});

Deno.test("openai: tool_calls pass through UNTOUCHED — agent.ts already builds OpenAI's shape", async () => {
  // This replaced a remap (`?? c.name`, `?? c.arguments`, `JSON.stringify` on the arguments, re-adding
  // `type`) that was dead code dressed as robustness: there is exactly ONE place a tool call is built,
  // and it already emits this. So the adapter passes them through, and the coupling is pinned HERE
  // instead — in both directions, because a pass-through is only correct while that stays true.
  const asAgentBuildsIt = {
    id: "t1",
    type: "function",
    function: { name: "repl_run", arguments: '{"code":"1"}' },
  };
  const out = toMessages([{ role: "assistant", content: "", tool_calls: [asAgentBuildsIt] }]);
  assertEquals(out[0].tool_calls, [asAgentBuildsIt]);
  // `null` rather than `""` for a tool-only turn. Also UNVERIFIED — both legal per OpenAI's types.
  assertEquals(out[0].content, null);

  // The other half of the coupling, observed: the message a REAL agent turn writes to its transcript,
  // put through the adapter. If agent.ts stops serialising the arguments, an object reaches the wire and
  // every request 400s — so the arguments must arrive as a JSON STRING that decodes to what was called.
  // (This used to grep agent.ts for `arguments: JSON.stringify(c.arguments)`, which a reformat breaks.)
  const { result } = await run([js("return 1"), { final: "done" }]);
  const built = result.transcript.find((m) =>
    (m as { tool_calls?: unknown[] }).tool_calls?.length
  ) as { tool_calls: unknown[] };
  assert(built, "the scripted turn made a tool call, so the transcript holds one");
  const [call] = toMessages([built as never])[0].tool_calls;
  assertEquals(call.type, "function");
  assertEquals(call.function.name, "repl_run");
  assertEquals(typeof call.function.arguments, "string", "OpenAI takes arguments as a JSON string");
  assertEquals(JSON.parse(call.function.arguments), { code: "return 1" });
});

Deno.test("openai: an image in a TOOL result rides in the tool message, not relocated", () => {
  // A returned `read()` Attachment comes back with its own call, so a tool result can carry an image. It stays
  // there. A branch used to move it into a following user message for `api.openai.com`, whose `tool`
  // role takes text parts only — deleted, because the two paths loom runs (vLLM, measured; Bedrock, by
  // construction) both accept it natively, and the OpenAI restriction was never exercised live. Without
  // the branch, OpenAI answers with a 400 naming the field, which is loud; dropping the image would
  // have been the silent failure. ONE message out, image included.
  // With the call it answers: a result that answers no call is re-shaped by the pairing guard
  // (`providers/rejection.ts`), which is not what this test is about.
  const out = toMessages([
    {
      role: "assistant",
      content: "",
      tool_calls: [{ id: "t1", type: "function", function: { name: "f", arguments: "{}" } }],
    },
    {
      role: "tool",
      tool_call_id: "t1",
      content: [
        { type: "text", text: '{"elapsed_ms":5}' },
        { type: "image", media_type: "image/jpeg", data: "BBBB" },
      ],
    },
  ]);
  assertEquals(out.length, 2, "no extra user message");
  assertEquals(out[1].role, "tool");
  assertEquals(out[1].tool_call_id, "t1");
  assertEquals(out[1].content[0], { type: "text", text: '{"elapsed_ms":5}' });
  assertEquals(out[1].content[1], {
    type: "image_url",
    image_url: { url: "data:image/jpeg;base64,BBBB" },
  });
});

Deno.test("openai: a text-only tool result adds nothing after it", () => {
  const out = toMessages([{
    role: "assistant",
    content: "",
    tool_calls: [{ id: "t1", type: "function", function: { name: "f", arguments: "{}" } }],
  }, { role: "tool", tool_call_id: "t1", content: "42" }]);
  assertEquals(out.slice(1), [{ role: "tool", tool_call_id: "t1", content: "42" }]);
});

Deno.test("openai: the system prompt passes through as a string", () => {
  const out = toMessages([{ role: "system", content: "be good" }]);
  assertEquals(out[0], { role: "system", content: "be good" });
});

/**
 * The part TYPES an OpenAI request carries. A `string` content is one text part — that is the shape the
 * adapter sends when there is nothing but words (see the header) — so the rule is asked of the whole
 * request rather than of its array-shaped messages only.
 */
function partTypes(body: { content?: unknown }[]): string[] {
  return body.flatMap((m) => {
    if (typeof m.content === "string") return ["text"];
    return ((m.content ?? []) as { type?: unknown }[]).map((p) => String(p?.type));
  });
}

Deno.test("openai: an attached .md goes as TEXT — no part of any other type is sent", async () => {
  // THE BUG (2026-10-05): a `.md` became a `document` block, which is Bedrock/Anthropic-native, and an
  // OpenAI-compatible endpoint answers `Only text and image_url are supported.` — for that turn AND for
  // every later one, since the block rides in the history. Whole conversations died that way, and the
  // message asking for the fix was refused too.
  const dir = await Deno.realPath(await Deno.makeTempDir({ prefix: "loom-openai-md-" }));
  try {
    const prose =
      "# Voice mode\n\nA .md is text, and the document block is for formats a model parses.\n";
    await Deno.writeTextFile(join(dir, "voice-mode.md"), prose);
    // The REAL writer every model-bound attachment goes through — not a hand-built block.
    const block = imageBlock(
      join(dir, "voice-mode.md"),
      [dir],
      { writeLine: () => {} },
      OPENAI_LIMITS,
    );
    assert(block, "precondition: imageBlock made a block for a readable .md");
    const out = toMessages([{
      role: "user",
      content: [{ type: "text", text: "read this" }, block],
    }]);
    // MUTANT, measured failing here: `imageBlock` building a `document` block for md/txt, as it did
    // before 2026-10-05 — the file's WORDS are then not in the request at all, only base64.
    const types = new Set(partTypes(out));
    for (const t of types) {
      assert(t === "text" || t === "image_url", `a part of type "${t}" reached the request`);
    }
    assert(types.has("text"), "precondition: something did go");
    assertStringIncludes(
      JSON.stringify(out),
      "A .md is text, and the document block is for formats a model parses.",
      "the markdown itself is what the model reads",
    );
    assertEquals(JSON.stringify(out).includes('"file"'), false, "and no file part was built");
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("openai: a document ALREADY in a transcript is stated, not sent as a `file` part", () => {
  // The second line of defence, and the shape a session file written by an older loom reaches: this wire
  // has no part a document can become (measured: SiliconFlow refuses a `file` part with a body naming no
  // `param` and no path, and the block then poisons every later request), so it goes as a STATEMENT.
  const paper = {
    type: "document",
    media_type: "application/pdf",
    format: "pdf",
    name: "paper-pdf",
    data: "JVBERi0xLjQK",
  };
  const out = toMessages([{ role: "user", content: [{ type: "text", text: "the paper" }, paper] }]);
  assertEquals([...new Set(partTypes(out))], ["text"], "a document is not a part of this wire");
  const said = JSON.stringify(out[0].content);
  assertStringIncludes(said, "the paper", "the message's own words stay");
  assertStringIncludes(said, "paper-pdf", "and the statement names the attachment");
  assertStringIncludes(said, "was not sent");

  // A message that is ONLY a document gets the statement alone — a string, not a one-element array — and
  // never an empty part, which is a refusal on its own.
  const only = toMessages([{ role: "user", content: [paper] }]);
  assertEquals(typeof only[0].content, "string");
  assertStringIncludes(only[0].content, "was not sent");

  // Inside a TOOL result, which is the shape the measurement was made on: the value is untouched and the
  // metadata line still ends the string (`./tool_meta.ts`).
  const tool = toMessages([{
    role: "assistant",
    content: "",
    tool_calls: [{ id: "t1", type: "function", function: { name: "f", arguments: "{}" } }],
  }, {
    role: "tool",
    tool_call_id: "t1",
    content: [{ type: "text", text: '{"bytes":149701}' }, paper],
    meta: { elapsed_ms: 5 },
  }]);
  assertStringIncludes(tool[1].content, '{"bytes":149701}');
  assertStringIncludes(tool[1].content, "was not sent");
  assertStringIncludes(tool[1].content, '[meta] {"elapsed_ms":5}');
  assertEquals(tool[1].content.trimEnd().endsWith('[meta] {"elapsed_ms":5}'), true, "last line");
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
