/**
 * THE ASSEMBLED TURN IS THE NON-STREAMED TURN, field for field — a differential test over scripted answers.
 *
 * Each script is a NON-STREAMED response body. A local server answers it two ways from the one script:
 * as JSON on the non-streamed route, and cut into stream events on the streaming route
 * (`fixtures/fake_streams.ts` — `converseEvents`, `completionChunks` — written from the wire side, not
 * from the adapter). Then:
 *
 *   expected = the REAL SDK's non-streamed call, parsed by the adapter's parser (`parseTurn`,
 *              `parseCompletion`) — what the provider returned before it streamed;
 *   actual   = the provider's `generate`, which now streams and assembles.
 *
 * They must be `assertEquals`-equal: text, every tool call (arguments arrive as JSON-text deltas),
 * reasoning with its signature, usage INCLUDING cache read/write (the agent-count card reads them), and
 * — through the empty-turn error, the one place the adapter reads it — the stop reason. Each script runs
 * at several delta sizes, down to one character, so no delta boundary is special. The assembled RAW body
 * is compared with the SDK's non-streamed output as well, because a field the parser ignores today is
 * still a field the next reader of the body will expect.
 */
import { assertEquals, assertInstanceOf, assertRejects, assertStringIncludes } from "@std/assert";
import {
  BedrockRuntimeClient,
  ConverseCommand,
  ConverseStreamCommand,
} from "@aws-sdk/client-bedrock-runtime";
import OpenAI from "openai";
import {
  assembleConverse,
  BedrockProvider,
  parseTurn,
  streamingFields,
} from "../loom/providers/bedrock.ts";
import { assembleCompletion, OpenAIProvider, parseCompletion } from "../loom/providers/openai.ts";
import { ContentRefusal, ProviderRejection } from "../loom/providers/rejection.ts";
import {
  completionChunks,
  converseEvents,
  fakeBedrockStream,
  fakeOpenAIStream,
  type Json,
  type Step,
} from "./fixtures/fake_streams.ts";
import { withFakeAws } from "./fixtures/fake_rejecting_providers.ts";

const loose = { sanitizeOps: false, sanitizeResources: false };
const MODEL = "us.anthropic.claude-opus-5";
const SIZES = [1, 3, 1000];
const SIG = "CAISyQQKdwgSEAEYAipA8JTMSU8wos0lmQGWl4Kae5BaNu9OkizxhQJ1GXelX8kquvnx/NDRVz/Bkkcc==";

// ── Bedrock ──────────────────────────────────────────────────────────────────────────────────────

const usage = (extra: Json = {}) => ({
  inputTokens: 7,
  outputTokens: 23,
  totalTokens: 10840,
  ...extra,
});

const BEDROCK_SCRIPTS: Record<string, Json> = {
  "text only, with cache read AND write": {
    output: {
      message: {
        role: "assistant",
        content: [{ text: 'Hello — ünïcode, "quotes", and\nnewlines.' }],
      },
    },
    stopReason: "end_turn",
    usage: usage({ cacheReadInputTokens: 10810, cacheWriteInputTokens: 512 }),
    metrics: { latencyMs: 1413 },
  },
  "encrypted reasoning (empty text + signature), text, two tool calls": {
    output: {
      message: {
        role: "assistant",
        content: [
          { reasoningContent: { reasoningText: { text: "", signature: SIG } } },
          { text: "Running two things." },
          {
            toolUse: {
              toolUseId: "tooluse_a1",
              name: "js",
              input: {
                code: 'console.log("a\\nb", `x`);\n// {nested: [1, 2]}',
                n: 3,
                deep: { a: [1, { b: null }] },
              },
              type: "tool_use",
            },
          },
          { toolUse: { toolUseId: "tooluse_b2", name: "wait", input: {}, type: "tool_use" } },
        ],
      },
    },
    stopReason: "tool_use",
    usage: usage({ cacheReadInputTokens: 0, cacheWriteInputTokens: 0 }),
    metrics: { latencyMs: 25741 },
  },
  "summarised reasoning text + signature, then a tool call only": {
    output: {
      message: {
        role: "assistant",
        content: [
          {
            reasoningContent: {
              reasoningText: { text: "Writing the 30 console.log lines...\n\n", signature: SIG },
            },
          },
          {
            toolUse: {
              toolUseId: "tooluse_c3",
              name: "js",
              input: { code: "1+1" },
              type: "tool_use",
            },
          },
        ],
      },
    },
    stopReason: "tool_use",
    usage: usage(),
    metrics: { latencyMs: 3258 },
  },
  "redacted reasoning beside text": {
    output: {
      message: {
        role: "assistant",
        content: [{ reasoningContent: { redactedContent: "AAECAwQFBgc=" } }, { text: "ok" }],
      },
    },
    stopReason: "end_turn",
    usage: usage(),
  },
};

/** The same script, non-streamed through the real SDK: the body a non-streamed provider parsed. */
async function nonStreamed(url: string, body: Json): Promise<Json> {
  const client = new BedrockRuntimeClient({
    region: "us-west-2",
    endpoint: url,
    credentials: { accessKeyId: "a", secretAccessKey: "b" },
  });
  const out = await client.send(new ConverseCommand({ modelId: MODEL, ...body }));
  const { $metadata: _m, ...rest } = out as Json;
  return rest;
}

async function streamedRaw(url: string, body: Json): Promise<Json> {
  const client = new BedrockRuntimeClient({
    region: "us-west-2",
    endpoint: url,
    credentials: { accessKeyId: "a", secretAccessKey: "b" },
  });
  const out = await client.send(new ConverseStreamCommand({ modelId: MODEL, ...body }));
  return await assembleConverse(out.stream ?? []);
}

const MSGS = [{ role: "user", content: [{ text: "hi" }] }];

for (const [name, res] of Object.entries(BEDROCK_SCRIPTS)) {
  for (const n of SIZES) {
    Deno.test({
      ...loose,
      name: `bedrock differential (${n}-char deltas): ${name}`,
      fn: async () => {
        const srv = await fakeBedrockStream(() => converseEvents(res, n), () => res);
        try {
          await withFakeAws(srv.url, async () => {
            const expected = parseTurn(await nonStreamed(srv.url, { messages: MSGS }), 64);
            const actual = await new BedrockProvider(MODEL, 64).generate(
              [{ role: "user", content: "hi" }],
              [],
            );
            assertEquals(actual, expected);
            // The raw body too: everything the SDK's non-streamed output carries, the assembly carries.
            assertEquals(
              await streamedRaw(srv.url, { messages: MSGS }),
              await nonStreamed(srv.url, { messages: MSGS }),
            );
          });
          assertEquals(
            srv.paths.filter((p) => p.endsWith("/converse-stream")).length,
            2,
            "the provider streamed",
          );
        } finally {
          await srv.close();
        }
      },
    });
  }
}

Deno.test({
  ...loose,
  name:
    "bedrock differential: an empty turn at max_tokens fails with the SAME error, naming the stop reason",
  fn: async () => {
    const res = {
      output: {
        message: {
          role: "assistant",
          content: [{ reasoningContent: { reasoningText: { text: "", signature: SIG } } }],
        },
      },
      stopReason: "max_tokens",
      usage: usage({ outputTokens: 64 }),
    };
    const srv = await fakeBedrockStream(() => converseEvents(res, 2), () => res);
    try {
      await withFakeAws(srv.url, async () => {
        const raw = await nonStreamed(srv.url, { messages: MSGS });
        let expected = "";
        try {
          parseTurn(raw, 64);
        } catch (e) {
          expected = (e as Error).message;
        }
        const err = await assertRejects(() =>
          new BedrockProvider(MODEL, 64).generate([{
            role: "user",
            content: "hi",
          }], [])
        );
        assertEquals((err as Error).message, expected);
        assertEquals(expected.includes("stopReason: max_tokens"), true, expected);
      });
    } finally {
      await srv.close();
    }
  },
});

Deno.test({
  ...loose,
  name:
    "bedrock differential: a tool call CUT OFF mid-JSON streams partial input and assembles to {}, as the non-streamed call returns",
  fn: async () => {
    // Measured live (haiku-4-5, maxTokens 80): the non-streamed call returned `input: {}` for a call cut
    // off at max_tokens, and the fine-grained stream sent the partial JSON text it had written.
    const res = {
      output: {
        message: {
          role: "assistant",
          content: [{ toolUse: { toolUseId: "t9", name: "js", input: {}, type: "tool_use" } }],
        },
      },
      stopReason: "max_tokens",
      usage: usage(),
    };
    const events: Step[] = [
      { messageStart: { role: "assistant" } },
      {
        contentBlockStart: {
          contentBlockIndex: 0,
          start: { toolUse: { toolUseId: "t9", name: "js", type: "tool_use" } },
        },
      },
      {
        contentBlockDelta: {
          contentBlockIndex: 0,
          delta: { toolUse: { input: '{"code": "console.log(1);\\nconsole' } },
        },
      },
      { contentBlockStop: { contentBlockIndex: 0 } },
      { messageStop: { stopReason: "max_tokens" } },
      { metadata: { usage: usage() } },
    ];
    const srv = await fakeBedrockStream(() => events, () => res);
    try {
      await withFakeAws(srv.url, async () => {
        const expected = parseTurn(await nonStreamed(srv.url, { messages: MSGS }), 64);
        const actual = await new BedrockProvider(MODEL, 64).generate([{
          role: "user",
          content: "hi",
        }], []);
        assertEquals(actual, expected);
        assertEquals(actual.toolCalls[0].arguments, {});
      });
    } finally {
      await srv.close();
    }
  },
});

Deno.test({
  ...loose,
  name:
    "bedrock: the request carries the fields that make the stream talk, and a non-Anthropic model gets none",
  fn: async () => {
    const res = BEDROCK_SCRIPTS["text only, with cache read AND write"];
    const srv = await fakeBedrockStream(() => converseEvents(res), () => res);
    try {
      await withFakeAws(
        srv.url,
        () =>
          new BedrockProvider(MODEL, 64).generate([{
            role: "user",
            content: "hi",
          }], []),
      );
      assertEquals(srv.bodies[0].additionalModelRequestFields, {
        anthropic_beta: ["fine-grained-tool-streaming-2025-05-14"],
        thinking: { type: "adaptive", display: "summarized" },
      });
    } finally {
      await srv.close();
    }
    // Opus 5 only for the display (measured: Haiku 4.5 / Sonnet 4.5 refuse adaptive thinking).
    assertEquals(streamingFields("us.anthropic.claude-haiku-4-5-20251001-v1:0"), {
      anthropic_beta: ["fine-grained-tool-streaming-2025-05-14"],
    });
    assertEquals(streamingFields("amazon.nova-pro-v1:0"), {});
  },
});

Deno.test({
  ...loose,
  name: "bedrock: a refusal at STREAM START is still a located ProviderRejection",
  fn: async () => {
    // The live shape (2026-09-25, `ConverseStream` with a blank text block): HTTP 400, ValidationException,
    // the non-streamed call's exact words.
    const message =
      "The text field in the ContentBlock object at messages.0.content.0 is blank. Add text to the text field, and try again.";
    const srv = await fakeBedrockStream(() => ({
      status: 400,
      type: "ValidationException",
      message,
    }));
    try {
      const err = await withFakeAws(
        srv.url,
        () =>
          assertRejects(() =>
            new BedrockProvider(MODEL, 64).generate([{
              role: "user",
              content: "hi",
            }], [])
          ),
      );
      assertInstanceOf(err, ProviderRejection);
      assertEquals(
        err.culprit !== undefined,
        true,
        "the refused block is located, so it can be quarantined",
      );
    } finally {
      await srv.close();
    }
  },
});

// ── OpenAI-compatible ────────────────────────────────────────────────────────────────────────────

const completion = (message: Json, usage: Json, finish = "stop") => ({
  id: "c1",
  object: "chat.completion",
  created: 0,
  model: "m",
  choices: [{ index: 0, message: { role: "assistant", ...message }, finish_reason: finish }],
  usage,
});

const OPENAI_SCRIPTS: Record<string, Json> = {
  "content only, with cached tokens": completion(
    { content: "Hello — ünïcode and\nnewlines." },
    {
      prompt_tokens: 900,
      completion_tokens: 12,
      total_tokens: 912,
      prompt_tokens_details: { cached_tokens: 640 },
    },
  ),
  "reasoning_content, content and two tool calls": completion(
    {
      reasoning_content: "Let me think about\nthis carefully.",
      content: "Running two.",
      tool_calls: [
        {
          id: "call_1",
          type: "function",
          function: {
            name: "js",
            arguments: JSON.stringify({ code: 'print("{x}")\n', n: [1, 2] }),
          },
        },
        { id: "call_2", type: "function", function: { name: "wait", arguments: "{}" } },
      ],
    },
    { prompt_tokens: 40, completion_tokens: 80, total_tokens: 120 },
    "tool_calls",
  ),
  "the OTHER spelling (`reasoning`), tool call only, content null": completion(
    {
      reasoning: "short thought",
      content: null,
      tool_calls: [{
        id: "call_3",
        type: "function",
        function: { name: "js", arguments: '{"code":"1"}' },
      }],
    },
    { prompt_tokens: 5, completion_tokens: 6, total_tokens: 11 },
    "tool_calls",
  ),
};

for (const [name, res] of Object.entries(OPENAI_SCRIPTS)) {
  for (const n of SIZES) {
    Deno.test({
      ...loose,
      name: `openai differential (${n}-char deltas): ${name}`,
      fn: async () => {
        const srv = fakeOpenAIStream(() => completionChunks(res, n), () => res);
        try {
          const sdk = new OpenAI({ apiKey: "k", baseURL: srv.url, maxRetries: 0 });
          const raw = await sdk.chat.completions.create({
            model: "m",
            messages: [{ role: "user", content: "hi" }],
          });
          const expected = parseCompletion(raw as unknown as Json);
          const actual = await new OpenAIProvider("m", srv.url, "k", 0.7, { attempts: 0 }).generate(
            [{ role: "user", content: "hi" }],
            [],
          );
          assertEquals(actual, expected);
          // The raw message, usage and finish reason, as the non-streamed body carries them.
          const stream = await sdk.chat.completions.create({
            model: "m",
            messages: [{ role: "user", content: "hi" }],
            stream: true,
            stream_options: { include_usage: true },
          });
          const assembled = await assembleCompletion(
            stream as unknown as AsyncIterable<Json>,
          ) as Json;
          const want = raw as unknown as Json;
          assertEquals(assembled.choices[0].message, want.choices[0].message);
          assertEquals(assembled.choices[0].finish_reason, want.choices[0].finish_reason);
          assertEquals(assembled.usage, want.usage);
          assertEquals(srv.bodies.filter((b) => b.stream).length, 2, "the provider streamed");
        } finally {
          await srv.close();
        }
      },
    });
  }
}

// AN EMPTY TURN, both transports: the non-streamed body through `parseCompletion` and the provider
// STREAMING the same answer fail with the SAME message, naming finish_reason — as Bedrock and Anthropic
// do. Reasoning alone is still empty. Before this, both came back as a turn with text "" and were stored.
const OPENAI_EMPTY: Record<string, { res: Json; says: string[] }> = {
  'a stop turn with content ""': {
    res: completion({ content: "" }, { prompt_tokens: 5, completion_tokens: 1, total_tokens: 6 }),
    says: ["openai returned an empty turn (finish_reason: stop) — no text and no tool call"],
  },
  "a stop turn with content null": {
    res: completion({ content: null }, { prompt_tokens: 5, completion_tokens: 0, total_tokens: 5 }),
    says: ["empty turn (finish_reason: stop)"],
  },
  "reasoning_content and nothing else": {
    res: completion(
      { content: null, reasoning_content: "I should answer... later" },
      { prompt_tokens: 5, completion_tokens: 40, total_tokens: 45 },
    ),
    says: ["empty turn (finish_reason: stop)", "only reasoning (40 output tokens)"],
  },
  "the other spelling (`reasoning`) and nothing else, cut off at length": {
    res: completion(
      { content: "", reasoning: "a long thought" },
      { prompt_tokens: 5, completion_tokens: 64, total_tokens: 69 },
      "length",
    ),
    says: [
      "empty turn (finish_reason: length)",
      "only reasoning (64 output tokens)",
      "output-token limit",
    ],
  },
};

for (const [name, { res, says }] of Object.entries(OPENAI_EMPTY)) {
  Deno.test({
    ...loose,
    name: "openai differential: an empty turn is an ERROR on both transports, not a reply — " +
      name,
    fn: async () => {
      const srv = fakeOpenAIStream(() => completionChunks(res, 3), () => res);
      try {
        const sdk = new OpenAI({ apiKey: "k", baseURL: srv.url, maxRetries: 0 });
        const raw = await sdk.chat.completions.create({
          model: "m",
          messages: [{ role: "user", content: "hi" }],
        });
        let expected = "";
        try {
          parseCompletion(raw as unknown as Json);
        } catch (e) {
          expected = (e as Error).message;
        }
        // MUTANT: drop the empty-turn check in parseCompletion — both come back as a turn with text "".
        // MUTANT: let reasoning count as a turn (`&& !reasoned`) — the reasoning-only cases return.
        for (const s of says) assertStringIncludes(expected, s);
        const err = await assertRejects(() =>
          new OpenAIProvider("m", srv.url, "k", 0.7, { attempts: 0 }).generate(
            [{ role: "user", content: "hi" }],
            [],
          )
        );
        assertEquals((err as Error).message, expected, "the streamed turn fails the same way");
        assertEquals(srv.bodies.filter((b) => b.stream).length, 1, "an empty turn is not retried");
      } finally {
        await srv.close();
      }
    },
  });
}

Deno.test({
  ...loose,
  name:
    "openai differential: an EMPTY content_filter turn is still a ContentRefusal, not an empty turn",
  fn: async () => {
    // The order in parseCompletion: the refusal checks come first, so a filtered turn with nothing in it
    // (the shape Bedrock's content_filtered arrived as) keeps its own outcome.
    const res = completion(
      { content: null, reasoning_content: "thinking about it" },
      { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 },
      "content_filter",
    );
    const srv = fakeOpenAIStream(() => completionChunks(res, 3), () => res);
    try {
      const sdk = new OpenAI({ apiKey: "k", baseURL: srv.url, maxRetries: 0 });
      const raw = await sdk.chat.completions.create({
        model: "m",
        messages: [{ role: "user", content: "hi" }],
      });
      // MUTANT: move the empty-turn check above the content_filter check — this is a plain Error.
      const e = (() => {
        try {
          parseCompletion(raw as unknown as Json);
        } catch (e) {
          return e;
        }
      })();
      assertInstanceOf(e, ContentRefusal);
      assertEquals(e.signal, "finish_reason: content_filter");
      const err = await assertRejects(() =>
        new OpenAIProvider("m", srv.url, "k", 0.7, { attempts: 0 }).generate(
          [{ role: "user", content: "hi" }],
          [],
        )
      );
      assertInstanceOf(err, ContentRefusal);
      assertEquals(err.signal, "finish_reason: content_filter");
    } finally {
      await srv.close();
    }
  },
});

Deno.test({
  ...loose,
  name: "openai: a refusal at STREAM START is still a located ProviderRejection",
  fn: async () => {
    const srv = fakeOpenAIStream(() => ({
      status: 400,
      message: "Invalid content",
      param: "messages.[0].content.[0]",
    }));
    try {
      const err = await assertRejects(() =>
        new OpenAIProvider("m", srv.url, "k", 0.7, { attempts: 0 }).generate([{
          role: "user",
          content: [{ type: "text", text: "hi" }],
        }], [])
      );
      assertInstanceOf(err, ProviderRejection);
      assertEquals(
        err.culprit !== undefined,
        true,
        "the refused block is located, so it can be quarantined",
      );
    } finally {
      await srv.close();
    }
  },
});

Deno.test({
  ...loose,
  name:
    "openai: a server that ignores stream: true and answers JSON is an ERROR, not an empty turn",
  fn: async () => {
    const server = Deno.serve(
      { port: 0, hostname: "127.0.0.1", onListen: () => {} },
      async (req) => {
        await req.json();
        return Response.json(OPENAI_SCRIPTS["content only, with cached tokens"]);
      },
    );
    try {
      const p = new OpenAIProvider("m", `http://127.0.0.1:${server.addr.port}/v1`, "k", 0.7, {
        attempts: 0,
      });
      const err = await assertRejects(() => p.generate([{ role: "user", content: "hi" }], []));
      assertEquals(
        (err as Error).message.includes("no stream events"),
        true,
        (err as Error).message,
      );
    } finally {
      await server.shutdown();
    }
  },
});
