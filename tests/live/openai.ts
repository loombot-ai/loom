// The two shape questions `providers/openai.ts` labels UNVERIFIED, asked of a REAL server.
//
// Both are choices between forms that `openai@6.49.0`'s own types permit either way, so no type
// declaration can settle them and no fake server can either — `tests/openai_wire_test.ts`'s
// `Deno.serve` accepts whatever it is sent, which is exactly why it cannot answer this. The only
// thing that can is an implementation: vLLM, SGLang, or `api.openai.com`.
//
// SKIPPED unless `LOOM_LIVE_OPENAI` is set, in the same `MODEL@URL` shape `--provider` takes:
//
//   LOOM_LIVE_OPENAI=qwen38@http://localhost:8000/v1 deno test -A tests/openai_live_test.ts
//   LOOM_LIVE_OPENAI=gpt-4o-mini@https://api.openai.com/v1 OPENAI_API_KEY=sk-… deno test -A …
//
// It exists so the answer costs 30 seconds against the NEXT endpoint that comes up rather than a
// fresh research task — the two questions have been folklore since the adapter was written, and
// "someone will curl it eventually" is what kept them that way.
//
// **Raw `fetch`, not `OpenAIProvider`.** The question is what the SERVER accepts, and the provider
// deliberately does not send these shapes — asking it to would mean changing the thing under test.//
// NOT IN THE DEFAULT SUITE (2026-10-13, Xiaohu: "these tests should be separated out — not run because
// a key exists, but because they are really needed; normally they do not run"). `deno task test` and
// `tools/test_changed.ts` both refuse this file, and a key in the environment is not consent. It runs
// ONLY from its own task:
//
//   OPENAI_API_KEY=sk-… deno task test:live
//
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { splitOpenAiSpec } from "../../loom/providers/factory.ts";

const spec = Deno.env.get("LOOM_LIVE_OPENAI");
const live = spec ? splitOpenAiSpec(spec) : undefined;

/** POST a raw body and report the status plus whatever the server said about it. */
async function ask(body: unknown): Promise<{ status: number; detail: string }> {
  const key = Deno.env.get("OPENAI_API_KEY");
  const res = await fetch(`${live!.baseUrl.replace(/\/+$/, "")}/chat/completions`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(key ? { authorization: `Bearer ${key}` } : {}),
    },
    body: JSON.stringify({ model: live!.model, max_tokens: 16, ...(body as object) }),
  });
  const text = await res.text();
  return { status: res.status, detail: text.slice(0, 400) };
}

Deno.test({
  name: "openai live: a text-only message is accepted as a one-element PARTS ARRAY",
  ignore: !live,
  async fn() {
    // `toMessages` sends a plain string for text-only content, on the belief that small
    // OpenAI-compatible servers take it more reliably than `[{type:"text",…}]`. Both are legal per
    // OpenAI's types (`content: string | Array<ChatCompletionContentPart>`), so the belief is about
    // implementations, not the spec. If the array form is accepted too, the `images.length ? … : …`
    // conditional in `toMessages` can go and every message can be parts.
    const r = await ask({
      messages: [{ role: "user", content: [{ type: "text", text: "say hi" }] }],
    });
    assertEquals(r.status, 200, `parts-array form REJECTED — keep the string form: ${r.detail}`);
  },
});

Deno.test({
  name: 'openai live: an assistant tool-only turn is accepted with content: ""',
  ignore: !live,
  async fn() {
    // `toMessages` sends `content: null` for a turn that only called tools (`m.content || null`).
    // `""` is equally legal (`content?: string | Array<…> | null`). If both work, that `|| null` is
    // one more conditional with nothing behind it.
    //
    // A tool call needs a tool to have been offered, or a server may reject the transcript for a
    // reason that has nothing to do with the empty content — so the request carries the tool it
    // claims to have called, and the tool result that answers it.
    const tool = {
      type: "function",
      function: {
        name: "get_time",
        description: "the current time",
        parameters: { type: "object", properties: {}, required: [] },
      },
    };
    const call = {
      id: "call_1",
      type: "function",
      function: { name: "get_time", arguments: "{}" },
    };
    const r = await ask({
      tools: [tool],
      messages: [
        { role: "user", content: "what time is it?" },
        { role: "assistant", content: "", tool_calls: [call] },
        { role: "tool", tool_call_id: "call_1", content: "12:00" },
      ],
    });
    assertEquals(r.status, 200, `content:"" REJECTED — keep content:null: ${r.detail}`);
  },
});

Deno.test({
  name: "openai live: a TOOL message is accepted as a parts array, and the model reads it",
  ignore: !live,
  async fn() {
    // The `user` probe above does not cover this: `tool` is a different role with a different
    // declared type (`string | ChatCompletionContentPartText[]` — text parts only, no images), so
    // "parts arrays work" had to be asked of it separately. This is the branch `toMessages` uses to
    // carry an IMAGE back from a tool, which is why it matters beyond tidiness.
    const r = await ask({
      tools: [{
        type: "function",
        function: {
          name: "get_time",
          description: "the current time",
          parameters: { type: "object", properties: {}, required: [] },
        },
      }],
      messages: [
        { role: "user", content: "what time is it?" },
        {
          role: "assistant",
          content: null,
          tool_calls: [{
            id: "call_1",
            type: "function",
            function: { name: "get_time", arguments: "{}" },
          }],
        },
        { role: "tool", tool_call_id: "call_1", content: [{ type: "text", text: "12:00" }] },
      ],
    });
    assertEquals(r.status, 200, `parts array in a tool message REJECTED: ${r.detail}`);
    // A 200 alone would not prove the content survived the template — an ignored tool result also
    // returns 200. The reply has to show the value came through.
    assertStringIncludes(r.detail, "12:00", "the tool result did not reach the model");
  },
});

Deno.test({
  name: "openai live: the endpoint is reachable at all (so a skip is never mistaken for a pass)",
  ignore: !live,
  async fn() {
    // Ordered last but read first when the others fail: a 404 or a connection refused would make
    // both probes above fail for a reason that says nothing about either shape.
    const r = await ask({ messages: [{ role: "user", content: "hi" }] });
    assert(
      r.status === 200,
      `the endpoint itself did not answer, so neither probe means anything: ${r.status} ${r.detail}`,
    );
  },
});
