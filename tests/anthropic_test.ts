// The Anthropic Messages provider (`loom/providers/anthropic.ts`) against a LOCAL Messages API
// (`fixtures/fake_streams.ts` `fakeAnthropicStream`: `Deno.serve`, real SSE framing — `event:`/`data:`,
// `ping`, `error` events mid-stream, frames split across reads, CRLF). What Bedrock gives an agent, each
// behaviour with the mutation that falsifies it named beside it. The stall rule and the mid-stream retry
// run in `stream_stall_anthropic_test.ts`, where the `anthropic` kind shares every case with Bedrock and OpenAI
// (`fixtures/stream_stall_cases.ts`).
import {
  assert,
  assertEquals,
  assertInstanceOf,
  assertRejects,
  assertStringIncludes,
} from "@std/assert";
import { join } from "@std/path";
import {
  AnthropicError,
  type AnthropicOptions,
  AnthropicProvider,
  anthropicRejection,
  assembleMessage,
  documentBlock,
  messagesUrl,
  parseMessage,
  requestBody,
  sseEvents,
  toAnthropic,
  TOOL_STREAMING_BETA,
} from "../loom/providers/anthropic.ts";
import { assembleConverse, toConverse } from "../loom/providers/bedrock.ts";
import { ANTHROPIC_LIMITS } from "../loom/providers/attachment_limits.ts";
import { cachePositions, cacheTtls, lastAssistantIndex } from "../loom/providers/cache_points.ts";
import { makeProvider, MissingKeyError, splitAnthropicSpec } from "../loom/providers/factory.ts";
import { withPiiHome } from "./fixtures/pii_home.ts";
import { ProviderRejection } from "../loom/providers/rejection.ts";
import { ATTEMPTS, RETRY_AFTER_MAX_MS, retryAfterMs } from "../loom/providers/retry.ts";
import { announcedWaits, assertSlept, onFakeClock, RATE } from "./fixtures/fake_clock.ts";
import { FakeTime } from "@std/testing/time";
import type { ChatMessage } from "../loom/providers/types.ts";
import { UsageError } from "../loom/usage_error.ts";
import { DEFAULT_MAX_CONTEXT, Rollout } from "../loom/worker/rollout.ts";
import { ttlFloor } from "./rollout_fixtures.ts";
import {
  anthropicAnswer,
  type AnthropicServer,
  fakeAnthropicStream,
  type Json,
  type Step,
} from "./fixtures/fake_streams.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

/** The request with its prompt-cache marks taken off. The cache is always on (round-2 D3), and a test of a
 * block's SHAPE is not a test of where the marks go — the `cache:` and `ttl:` tests pin those. */
function unmarked<T>(w: T): T {
  return JSON.parse(JSON.stringify(w, (k, v) => k === "cache_control" ? undefined : v));
}

const b64 = (s: string) => btoa(s);
const user = (content: unknown): ChatMessage => ({ role: "user", content });

/** A provider aimed at `srv`, as shipped: its retry budget is `ATTEMPTS` and its backoff a real sleep, so a test
 * that reaches a retry runs it on a fake clock (`onFakeClock`) and reads the waits off the retry notices. */
function aimed(srv: AnthropicServer, o: AnthropicOptions = {}) {
  return new AnthropicProvider("claude-test", {
    baseUrl: srv.url,
    apiKey: "sk-test",
    maxTokens: 64,
    ...o,
  });
}

async function withFake<T>(
  script: Parameters<typeof fakeAnthropicStream>[0],
  fn: (srv: AnthropicServer) => Promise<T>,
  opts?: Parameters<typeof fakeAnthropicStream>[1],
): Promise<T> {
  const srv = fakeAnthropicStream(script, opts);
  try {
    return await fn(srv);
  } finally {
    await srv.close();
  }
}

const refuse = (
  status: number,
  type: string,
  message: string,
  headers?: Record<string, string>,
) => ({ status, type, message, headers });

// ── SSE framing ──────────────────────────────────────────────────────────────────────────────────

Deno.test("sse: one BYTE per read, CRLF, a multi-byte character, comments and multi-line data parse whole", async () => {
  // MUTANTS: decode without `{stream: true}` (the split "é" becomes two U+FFFD), or drop the held "\r"
  // (a CRLF split across reads reads as two line ends — an event boundary in the middle of an event).
  const text = ': a comment\r\nevent: a\r\ndata: {"x":"é✓"}\r\n\r\n' +
    "event: b\ndata: line1\ndata: line2\n\n" + "data: an unterminated tail is discarded";
  const bytes = new TextEncoder().encode(text);
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      for (const b of bytes) c.enqueue(new Uint8Array([b]));
      c.close();
    },
  });
  const got = [];
  for await (const ev of sseEvents(body)) got.push(ev);
  assertEquals(got, [
    { event: "a", data: '{"x":"é✓"}' },
    { event: "b", data: "line1\nline2" },
  ]);
});

// ── a whole turn over the wire ───────────────────────────────────────────────────────────────────

/** Thinking (signed), text and a tool call whose input streams in pieces — the shape of a real turn. */
function toolTurn(): Step[] {
  return [
    {
      type: "message_start",
      message: {
        id: "msg_1",
        type: "message",
        role: "assistant",
        content: [],
        usage: {
          input_tokens: 12,
          cache_read_input_tokens: 5000,
          cache_creation_input_tokens: 300,
          output_tokens: 1,
        },
      },
    },
    { type: "ping" },
    {
      type: "content_block_start",
      index: 0,
      content_block: { type: "thinking", thinking: "", signature: "" },
    },
    {
      type: "content_block_delta",
      index: 0,
      delta: { type: "thinking_delta", thinking: "Let me " },
    },
    {
      type: "content_block_delta",
      index: 0,
      delta: { type: "thinking_delta", thinking: "think." },
    },
    {
      type: "content_block_delta",
      index: 0,
      delta: { type: "signature_delta", signature: "EqQBCkYIBxgCKkA+sig==" },
    },
    { type: "content_block_stop", index: 0 },
    { type: "content_block_start", index: 1, content_block: { type: "text", text: "" } },
    { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "I'll look ✓." } },
    { type: "content_block_stop", index: 1 },
    {
      type: "content_block_start",
      index: 2,
      content_block: { type: "tool_use", id: "toolu_1", name: "repl_run", input: {} },
    },
    {
      type: "content_block_delta",
      index: 2,
      delta: { type: "input_json_delta", partial_json: '{"code":"re' },
    },
    {
      type: "content_block_delta",
      index: 2,
      delta: { type: "input_json_delta", partial_json: 'turn 1"}' },
    },
    { type: "content_block_stop", index: 2 },
    {
      type: "message_delta",
      delta: { stop_reason: "tool_use", stop_sequence: null },
      usage: { output_tokens: 42 },
    },
    { type: "message_stop" },
  ];
}

Deno.test("wire: thinking, text and a streamed tool call, in 7-byte CRLF pieces, assemble into the turn", async () => {
  await withFake(() => toolTurn(), async (srv) => {
    let events = 0;
    const turn = await aimed(srv).generate([user("go")], [], { onEvent: () => events++ });
    assertEquals(turn.text, "I'll look ✓.");
    assertEquals(turn.toolCalls, [{
      id: "toolu_1",
      name: "repl_run",
      arguments: { code: "return 1" },
    }]);
    assertEquals(turn.reasoning, { text: "Let me think.", signature: "EqQBCkYIBxgCKkA+sig==" });
    // Bedrock's numbers: `input` is the uncached part, the cache reads and writes beside it.
    // MUTANT: map cacheWrite from cache_read_input_tokens — this line fails.
    assertEquals(turn.usage, { input: 12, output: 42, cacheRead: 5000, cacheWrite: 300 });
    // EVERY event reaches the stall watchdog, the ping included. MUTANT: `continue` on ping before onEvent.
    assertEquals(events, toolTurn().length);
  }, { split: 7, crlf: true });
});

Deno.test("wire: POST {base}/v1/messages with x-api-key, anthropic-version and the tool-streaming beta; max_tokens ALWAYS", async () => {
  await withFake(() => anthropicAnswer(["ok"]), async (srv) => {
    const tools = [{
      name: "repl_run",
      description: "run code",
      parameters: { type: "object", properties: { code: { type: "string" } } },
    }];
    await aimed(srv, { maxTokens: undefined }).generate(
      [{ role: "system", content: "you are loom" }, user("hi")],
      tools,
    );
    await new AnthropicProvider("claude-test", {
      baseUrl: srv.url + "/v1/",
      apiKey: "k2",
      maxTokens: 77,
    })
      .generate([user("hi")], []);
    assertEquals(
      srv.paths,
      ["/v1/messages", "/v1/messages"],
      "a base ending in /v1 is not doubled",
    );
    const h = srv.headers[0];
    assertEquals(h.get("x-api-key"), "sk-test");
    assertEquals(h.get("anthropic-version"), "2023-06-01");
    assertEquals(h.get("anthropic-beta"), TOOL_STREAMING_BETA);
    assertEquals(srv.headers[1].get("x-api-key"), "k2");
    const [a, b] = srv.bodies;
    // MUTANT: drop `max_tokens` from requestBody, or default it to undefined — both fail here.
    assertEquals(a.max_tokens, AnthropicProvider.DEFAULT_MAX_TOKENS);
    assertEquals(a.max_tokens, 32768);
    assertEquals(b.max_tokens, 77);
    assertEquals(a.stream, true);
    assertEquals(a.model, "claude-test");
    assertEquals(a.system[0].text, "you are loom");
    assert(!a.messages.some((m: Json) => m.role === "system"), "the system prompt leaves the list");
    assertEquals(a.tools, [{
      name: "repl_run",
      description: "run code",
      input_schema: { type: "object", properties: { code: { type: "string" } } },
    }]);
  });
  assertEquals(
    messagesUrl("https://proxy.example/anthropic"),
    "https://proxy.example/anthropic/v1/messages",
  );
  // Thinking is asked for exactly where Bedrock asks (`streamingFields`): Opus 5, adaptive + summarized.
  assertEquals(requestBody("claude-opus-5", [], [], [], 1).thinking, {
    type: "adaptive",
    display: "summarized",
  });
  assertEquals(requestBody("claude-haiku-4-5", [], [], [], 1).thinking, undefined);
});

// ── prompt caching ───────────────────────────────────────────────────────────────────────────────

function longTranscript(n: number): ChatMessage[] {
  const t: ChatMessage[] = [{ role: "system", content: "you are loom" }];
  for (let i = 0; i < n; i++) {
    t.push(
      i % 2 === 0 ? user("question " + i) : {
        role: "assistant",
        content: "answer " + i,
        reasoning: { text: "", signature: "sig" + i },
      },
    );
  }
  return t;
}

Deno.test("cache: cache_control at EXACTLY Bedrock's cache points — after the system prompt, then cachePositions; four at most", () => {
  for (const n of [1, 3, 8, 9, 17, 25, 40]) {
    const t = longTranscript(n);
    const { system, messages } = toAnthropic(t);
    const conv = toConverse(t);
    const marked = messages.flatMap((m, i) =>
      (m.content as Json[]).some((b) => b.cache_control) ? [i] : []
    );
    const pointed = conv.messages.flatMap((m, i) =>
      (m.content as Json[]).some((b) => b.cachePoint) ? [i] : []
    );
    assertEquals(marked, pointed, `${n} messages: the same messages as Bedrock's cachePoints`);
    assertEquals(
      marked,
      [...cachePositions(messages.length, lastAssistantIndex(messages))].sort((a, b) => a - b),
    );
    assertEquals(system.at(-1)!.cache_control, { type: "ephemeral" });
    const all = JSON.stringify({ system, messages }).split('"cache_control"').length - 1;
    assert(all <= 4, `${n} messages: ${all} cache marks — the API's maximum is four`);
    // Never on a thinking block (the API refuses to cache one directly): on the text after it.
    for (const m of messages) {
      for (const b of m.content as Json[]) {
        if (b.type === "thinking") assertEquals(b.cache_control, undefined);
      }
    }
  }
  // And the request never reaches back into the transcript: marks are on COPIES.
  const t = longTranscript(9);
  toAnthropic(t);
  assert(!JSON.stringify(t).includes("cache_control"), "a cache mark leaked into the transcript");
});

// The prompt cache is ALWAYS on (round-2 D3: `--no-cache` and every `cache` parameter removed).
// MUTANT, measured failing: `toAnthropic` marking only under a flag defaulting off, as it did.
Deno.test("cache: the provider always marks the prompt cache, built directly or through the factory", async () => {
  await withFake(() => anthropicAnswer(["ok"]), async (srv) => {
    const t = longTranscript(9);
    await aimed(srv).generate(t, []);
    await (await makeProvider(`anthropic:claude-test@${srv.url}`, 64)).generate(t, []);
    const has = srv.bodies.map((b) => JSON.stringify(b).includes('"cache_control"'));
    assertEquals(has, [true, true]);
    assertEquals(srv.bodies[1].max_tokens, 64, "--max-tokens reaches it through the factory");
  });
});

/**
 * A STREAMED TOOL INPUT IS AN OBJECT, from BOTH providers (round-2 D5). Both APIs define a tool's input as
 * one — Anthropic's `tool_use.input` is an object and its `input_schema` must be `type: "object"`;
 * Bedrock's `ToolInputSchema` says "The top level schema type must be object" — and the two copies of
 * `parseToolInput` had drifted: Bedrock passed `[1,2]` or `3` through as the input. One shared copy
 * (`providers/shared.ts`) now gives `{}` for a non-object, an empty and a cut-off input alike.
 *
 * MUTANT, measured failing here: `parseToolInput` returning `JSON.parse(json)` unchecked (Bedrock's old
 * copy) — the array and the number reach both providers' turns.
 */
Deno.test("tools: a streamed tool input that is not an OBJECT is {} — Bedrock and Anthropic alike", async () => {
  const cases: [string, unknown][] = [
    ['{"code":"1"}', { code: "1" }],
    ["[1,2]", {}],
    ["3", {}],
    ['"s"', {}],
    ["null", {}],
    ['{"code":"cut', {}],
    ["", {}],
  ];
  for (const [json, want] of cases) {
    const bedrock = await assembleConverse([
      { messageStart: { role: "assistant" } },
      {
        contentBlockStart: {
          contentBlockIndex: 0,
          start: { toolUse: { toolUseId: "t", name: "x" } },
        },
      },
      { contentBlockDelta: { contentBlockIndex: 0, delta: { toolUse: { input: json } } } },
      { contentBlockStop: { contentBlockIndex: 0 } },
      { messageStop: { stopReason: "tool_use" } },
    ]);
    // deno-lint-ignore no-explicit-any
    const got = (bedrock as any).output.message.content[0].toolUse.input;
    assertEquals(got, want, "bedrock: " + JSON.stringify(json));
    const events = async function* () {
      const e = (event: string, data: unknown) => ({ event, data: JSON.stringify(data) });
      yield e("message_start", { type: "message_start", message: { role: "assistant" } });
      yield e("content_block_start", {
        type: "content_block_start",
        index: 0,
        content_block: { type: "tool_use", id: "t", name: "x", input: {} },
      });
      yield e("content_block_delta", {
        type: "content_block_delta",
        index: 0,
        delta: { type: "input_json_delta", partial_json: json },
      });
      yield e("content_block_stop", { type: "content_block_stop", index: 0 });
      yield e("message_stop", { type: "message_stop" });
    };
    const msg = await assembleMessage(events());
    assertEquals(msg.content[0].input, want, "anthropic: " + JSON.stringify(json));
  }
});

// ── thinking ─────────────────────────────────────────────────────────────────────────────────────

Deno.test("thinking: a signed block goes back FIRST on the next turn, signature byte for byte", async () => {
  await withFake(() => toolTurn(), async (srv) => {
    const p = aimed(srv);
    const turn = await p.generate([user("go")], []);
    const history: ChatMessage[] = [
      user("go"),
      {
        role: "assistant",
        content: turn.text,
        reasoning: turn.reasoning,
        tool_calls: turn.toolCalls.map((c) => ({
          id: c.id,
          type: "function",
          function: { name: c.name, arguments: JSON.stringify(c.arguments) },
        })),
      },
      { role: "tool", tool_call_id: "toolu_1", content: "1" },
    ];
    await p.generate(history, []);
    const back = srv.bodies[1].messages[1].content;
    // MUTANT: push the thinking block after the text — the first assertion fails.
    assertEquals(back[0], {
      type: "thinking",
      thinking: "Let me think.",
      signature: "EqQBCkYIBxgCKkA+sig==",
    });
    assertEquals(back[1].type, "text");
    assertEquals(back[2], {
      type: "tool_use",
      id: "toolu_1",
      name: "repl_run",
      input: { code: "return 1" },
    });
    assertEquals(srv.bodies[1].messages[2].content[0].type, "tool_result");
  });
});

Deno.test("thinking: redacted blocks come back VERBATIM and IN ORDER with the signed ones", async () => {
  const steps: Step[] = [
    {
      type: "message_start",
      message: { role: "assistant", content: [], usage: { input_tokens: 1, output_tokens: 1 } },
    },
    {
      type: "content_block_start",
      index: 0,
      content_block: { type: "thinking", thinking: "A", signature: "" },
    },
    { type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "SA" } },
    { type: "content_block_stop", index: 0 },
    {
      type: "content_block_start",
      index: 1,
      content_block: { type: "redacted_thinking", data: "ENCRYPTED-1" },
    },
    { type: "content_block_stop", index: 1 },
    {
      type: "content_block_start",
      index: 2,
      content_block: { type: "thinking", thinking: "B", signature: "" },
    },
    { type: "content_block_delta", index: 2, delta: { type: "signature_delta", signature: "SB" } },
    { type: "content_block_stop", index: 2 },
    { type: "content_block_start", index: 3, content_block: { type: "text", text: "done" } },
    { type: "content_block_stop", index: 3 },
    { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 9 } },
    { type: "message_stop" },
  ];
  await withFake(() => steps, async (srv) => {
    const p = aimed(srv);
    const turn = await p.generate([user("go")], []);
    // `text`/`signature` stay the FIRST signed block's — what Bedrock readers see.
    assertEquals(turn.reasoning?.text, "A");
    assertEquals(turn.reasoning?.signature, "SA");
    await p.generate([user("go"), {
      role: "assistant",
      content: turn.text,
      reasoning: turn.reasoning,
    }, user("more")], []);
    // MUTANT: in `thinkingBlocks`, ignore `blocks` (send only text/signature, as Bedrock does) — the
    // redacted block and the second signed block are gone and this fails.
    assertEquals(srv.bodies[1].messages[1].content, [
      { type: "thinking", thinking: "A", signature: "SA" },
      { type: "redacted_thinking", data: "ENCRYPTED-1" },
      { type: "thinking", thinking: "B", signature: "SB" },
      { type: "text", text: "done" },
    ]);
  });
  // A turn whose ONLY thinking is redacted keeps it too — Bedrock's parseTurn drops it.
  const only = parseMessage({
    content: [{ type: "redacted_thinking", data: "X" }, { type: "text", text: "hi" }],
    usage: {},
  });
  assertEquals(only.reasoning, { text: "", blocks: [{ type: "redacted_thinking", data: "X" }] });
});

Deno.test("thinking: reasoning with NO signature (another provider's) is not sent — it would be refused", () => {
  const { messages } = toAnthropic([
    user("q"),
    { role: "assistant", content: "a", reasoning: { text: "plain vLLM reasoning" } },
    user("q2"),
  ]);
  assertEquals(messages[1].content, [{ type: "text", text: "a" }]);
});

// ── tools ────────────────────────────────────────────────────────────────────────────────────────

Deno.test("tools: calls become tool_use with an OBJECT input; a run of results is ONE user message, meta line last", () => {
  const { messages } = unmarked(toAnthropic([
    user("go"),
    {
      role: "assistant",
      content: "",
      tool_calls: [
        { id: "t1", type: "function", function: { name: "repl_run", arguments: '{"code":"1"}' } },
        { id: "t2", type: "function", function: { name: "repl_sh", arguments: "not json" } },
      ],
    },
    {
      role: "tool",
      tool_call_id: "t1",
      content: [{ type: "text", text: "one" }],
      meta: { elapsed_ms: 3 },
    },
    { role: "tool", tool_call_id: "t2", content: "" },
  ]));
  assertEquals(messages[1].content, [
    { type: "tool_use", id: "t1", name: "repl_run", input: { code: "1" } },
    { type: "tool_use", id: "t2", name: "repl_sh", input: {} },
  ]);
  assertEquals(messages.length, 3, "both results in one message");
  assertEquals(messages[2].content, [
    {
      type: "tool_result",
      tool_use_id: "t1",
      content: [{ type: "text", text: "one" }, { type: "text", text: '\n[meta] {"elapsed_ms":3}' }],
    },
    // A "" text block is refused inside a tool_result; an empty result is not.
    { type: "tool_result", tool_use_id: "t2", content: [] },
  ]);
});

Deno.test('blank text: a "" block is dropped and a message with nothing to say gets a placeholder', () => {
  const { messages } = unmarked(toAnthropic([
    user([{ type: "text", text: "" }, { type: "text", text: "real" }]),
    { role: "assistant", content: " \n" },
    user("  "),
  ]));
  assertEquals(messages[0].content, [{ type: "text", text: "real" }]);
  assertEquals(messages[1].content, [{ type: "text", text: "(no text)" }]);
  assertEquals(messages[2].content, [{ type: "text", text: "(empty message)" }]);
});

Deno.test("empty turn: no text and no tool call is an ERROR naming stop_reason, and max_tokens says what to raise", () => {
  const err = (() => {
    try {
      parseMessage({
        content: [{ type: "thinking", thinking: "", signature: "s" }],
        stop_reason: "max_tokens",
        usage: { output_tokens: 64 },
      }, 64);
    } catch (e) {
      return e as Error;
    }
  })();
  assert(err, "an empty turn must not be a turn");
  assertStringIncludes(err.message, "stop_reason: max_tokens");
  assertStringIncludes(err.message, "only thinking (64 output tokens)");
  assertStringIncludes(err.message, "raise --max-tokens above 64");
});

// ── images and documents ─────────────────────────────────────────────────────────────────────────

Deno.test("attachments: an image and a PDF as native blocks, text documents as text sources, Office as a note", () => {
  const { messages } = toAnthropic([user([
    { type: "text", text: "look" },
    { type: "image", media_type: "image/png", data: "iVBORw0KGgo=" },
    {
      type: "document",
      format: "pdf",
      media_type: "application/pdf",
      name: "paper",
      data: b64("%PDF-1.4 /Type /Page"),
    },
    {
      type: "document",
      format: "md",
      media_type: "text/markdown",
      name: "notes",
      data: b64("# hi"),
    },
    {
      type: "document",
      format: "docx",
      media_type: "application/x",
      name: "memo",
      data: b64("PK"),
    },
  ])]);
  const c = messages[0].content;
  assertEquals(c[1], {
    type: "image",
    source: { type: "base64", media_type: "image/png", data: "iVBORw0KGgo=" },
  });
  assertEquals(c[2], {
    type: "document",
    source: { type: "base64", media_type: "application/pdf", data: b64("%PDF-1.4 /Type /Page") },
    title: "paper",
  });
  assertEquals(c[3], {
    type: "document",
    source: { type: "text", media_type: "text/plain", data: "# hi" },
    title: "notes",
  });
  assertEquals(c[4].type, "text");
  assertStringIncludes(c[4].text, "memo is a docx document");
  assertEquals(
    documentBlock({ format: "txt", name: "e", data: "" }).type,
    "text",
    "an empty text document is not sent empty",
  );
});

Deno.test("attachments: the per-REQUEST cap is ANTHROPIC_LIMITS' — the 101st image drops the OLDEST, in the request only", () => {
  assertEquals(new AnthropicProvider("m", { apiKey: "k" }).attachmentLimits, ANTHROPIC_LIMITS);
  assertEquals(ANTHROPIC_LIMITS.image.perRequest, 100);
  // 5 MiB of base64 is the model's limit (measured through Bedrock); raw bytes are 3/4 of it.
  assertEquals(ANTHROPIC_LIMITS.image.bytes, 5242880 * 3 / 4);
  const t: ChatMessage[] = [];
  for (let i = 0; i < 101; i++) {
    t.push(
      user([{ type: "text", text: "img " + i }, {
        type: "image",
        media_type: "image/png",
        data: "iVBORw0KGgo" + i,
      }]),
    );
  }
  const { messages } = toAnthropic(t);
  const images = messages.flatMap((m) => (m.content as Json[]).filter((b) => b.type === "image"));
  // MUTANT: `ANTHROPIC_LIMITS.image.perRequest: null` — all 101 are sent and this fails.
  assertEquals(images.length, 100);
  assertEquals(messages[0].content[1].type, "text", "the oldest became a note");
  assertStringIncludes(messages[0].content[1].text, "Anthropic");
  assertEquals(t[0].content[1].type, "image", "the transcript keeps it");
});

// ── refusals ─────────────────────────────────────────────────────────────────────────────────────

Deno.test("rejection: a 400 naming messages.N.content.M is a ProviderRejection carrying the API's words, never retried", async () => {
  const msg =
    "messages.0.content.1.image.source.base64: image exceeds 5 MB maximum: 5763444 bytes > 5242880 bytes";
  await withFake(() => refuse(400, "invalid_request_error", msg), async (srv) => {
    const err = await aimed(srv).generate([
      { role: "system", content: "sys" },
      user([{ type: "text", text: "see" }, {
        type: "image",
        media_type: "image/png",
        data: "AAAA",
      }]),
    ], []).then(() => null, (e) => e);
    assertInstanceOf(err, ProviderRejection);
    assertEquals(err.message, msg, "the API's own words, unchanged");
    assertEquals(err.provider, "anthropic");
    assertEquals(err.status, 400);
    assertEquals(srv.bodies.length, 1, "a refusal is the same next time");
  });
});

Deno.test("rejection: prompt too long is a rejection classified tooLong — compacted, never rewritten", async () => {
  await withFake(
    () =>
      refuse(400, "invalid_request_error", "prompt is too long: 205000 tokens > 200000 maximum"),
    async (srv) => {
      const err = await aimed(srv).generate([user("messages.0.content.0 is quoted in here")], [])
        .then(() => null, (e) => e);
      assertInstanceOf(err, ProviderRejection);
      // No block is wrong — the history is long — so the agent compacts (`#repair`) instead of
      // rewriting, which would keep every character. MUTANT: `isTooLong` without "prompt is too long".
      assertEquals(err.tooLong, true);
      assertEquals(srv.bodies.length, 1);
    },
  );
  await withFake(
    () => refuse(413, "request_too_large", "Request exceeds the maximum allowed number of bytes."),
    async (srv) => {
      const err = await aimed(srv).generate([user("x")], []).then(() => null, (e) => e);
      assertInstanceOf(err, ProviderRejection);
      assertEquals(err.status, 413);
      assertEquals(srv.bodies.length, 1);
    },
  );
});

Deno.test("rejection: classified by status, never by words — a throttle is not poison; mid-stream the TYPE carries it", () => {
  // A throttle is not poison, whatever its words name.
  assertEquals(
    anthropicRejection(new AnthropicError("rate_limit_error", "messages.0.content.0", 429)),
    undefined,
  );
  // Mid-stream (no status): the TYPE carries it.
  assertInstanceOf(
    anthropicRejection(new AnthropicError("invalid_request_error", "messages.0.content.0: x")),
    ProviderRejection,
  );
  // Too long is told apart from content, in each provider's words (`isTooLong`).
  for (
    const m of [
      "prompt is too long: 205000 tokens > 200000 maximum",
      "Input is too long for requested model.",
      "This model's maximum context length is 128000 tokens. However, your messages resulted in 130000 tokens.",
    ]
  ) assertEquals(new ProviderRejection(m, "x", 400).tooLong, true, m);
  assertEquals(
    new ProviderRejection("messages.0.content.1.image.source.base64: image exceeds 5 MB", "x", 400)
      .tooLong,
    false,
  );
});

/** One task-mode root over `history` — the agent's own quarantine path, not a unit of it. */
async function runTask(p: AnthropicProvider, history: ChatMessage[], workdir: string) {
  const rollout = new Rollout({
    maxContext: DEFAULT_MAX_CONTEXT,
    task: "carry on",
    workdir,
    logDir: join(workdir, "logs"),
    provider: p,
    rolloutTtlSec: ttlFloor(30),
    mode: "task",
    resume: history,
  });
  try {
    const root = rollout.start();
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline && !(root.lastHandoff && root.status !== "running")) {
      await new Promise((r) => setTimeout(r, 20));
    }
    assert(
      root.lastHandoff && root.status !== "running",
      "the root never finished: " + root.status,
    );
    return {
      transcript: root.transcript as ChatMessage[],
      status: root.status,
      logDir: root.logDir,
    };
  } finally {
    await rollout.close();
  }
}

Deno.test("poison: a refused image in an Anthropic history is REWRITTEN as text by the agent and the conversation continues", async () => {
  const image = "iVBORw0KGgo" + "A".repeat(4000);
  const dir = await scratchDir("loom-anthropic-poison-");
  try {
    await withFake((_n, body) => {
      const i = body.messages.findIndex((m: Json) =>
        (m.content as Json[]).some((b) => b.type === "image")
      );
      if (i === -1) return anthropicAnswer(["ok"]);
      const j = (body.messages[i].content as Json[]).findIndex((b) => b.type === "image");
      return refuse(
        400,
        "invalid_request_error",
        `messages.${i}.content.${j}.image.source.base64: image exceeds 5 MB maximum: 5763444 bytes > 5242880 bytes`,
      );
    }, async (srv) => {
      const history: ChatMessage[] = [
        {
          role: "user",
          from: "human",
          content: [{ type: "text", text: "what is this?" }, {
            type: "image",
            media_type: "image/png",
            data: image,
          }],
        },
        { role: "assistant", from: "agent", content: "A big picture." },
      ];
      const run = await runTask(aimed(srv), history, dir);
      // The picture is OLDER than the last answer, so the refused request added nothing structured: the
      // whole history is rewritten, in one repair (`refused_turn.ts`).
      assertEquals(srv.bodies.length, 2, "one refusal, one retry");
      assert(!JSON.stringify(srv.bodies[1]).includes(image), "the retry still carried the image");
      const first = run.transcript.find((m) =>
        m.role === "user" && JSON.stringify(m.content).includes("what is this?")
      )!;
      assertStringIncludes(first.content, "what is this?\n[loom] an image (image/png");
      assertEquals(run.status, "idle");
    });
  } finally {
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
});

// ── authentication ───────────────────────────────────────────────────────────────────────────────

Deno.test("auth: a 401 names ANTHROPIC_API_KEY and is not retried", async () => {
  await withFake(() => refuse(401, "authentication_error", "invalid x-api-key"), async (srv) => {
    const err = await aimed(srv).generate([user("hi")], []).then(() => null, (e) => e);
    assert(err instanceof Error && !(err instanceof ProviderRejection), String(err));
    assertStringIncludes(err.message, "invalid x-api-key");
    assertStringIncludes(err.message, "ANTHROPIC_API_KEY");
    assertStringIncludes(err.message, "was refused");
    assertEquals(srv.bodies.length, 1);
  });
});

Deno.test("factory: anthropic:MODEL needs the ANTHROPIC_API_KEY pii entry before any request; @URL (a proxy) does not; the key is sent", async () => {
  // **THE KEY IS A PII ENTRY NOW**: `ANTHROPIC_API_KEY` is the NAME the adapter's key
  // is stored under in ~/.loom/pii.json, and this test pins its own home (`withPiiHome`) so neither this
  // machine's list nor the environment can decide the answer - no `withEnvWindow` lock is needed any more.
  // ONE HOME PER CASE, never nested: `withPiiHome` loads and then CLEARS the registry (and the home that
  // came with it), so a case inside another case would be reading the process's own list again.
  //
  // (1) AN EMPTY LIST: the provider is built (a session opens, on every front end), and its FIRST CALL is
  // refused before any request, naming the pii entry (`factory.ts` `KeylessProvider`).
  await withPiiHome({}, async () => {
    const p = await makeProvider("anthropic:claude-opus-4-1");
    const e = await assertRejects(() => p.generate([user("hi")], []), MissingKeyError);
    assertStringIncludes(e.message, "ANTHROPIC_API_KEY has no value in ~/.loom/pii.json");
  });
  // (2) WITH THE VALUE IN THE LIST: a proxy spec sends it, and the protocol's own endpoint is called with it.
  await withPiiHome({ ANTHROPIC_API_KEY: "sk-from-pii" }, async () => {
    await withFake(() => anthropicAnswer(["ok"]), async (srv) => {
      await (await makeProvider(`anthropic:claude-test@${srv.url}`)).generate([user("hi")], []);
      assertEquals(srv.headers[0].get("x-api-key"), "sk-from-pii");
    });
    const p = await makeProvider("anthropic:claude-opus-4-1") as AnthropicProvider;
    assertEquals(p.url, "https://api.anthropic.com/v1/messages");
    assertEquals(p.model, "claude-opus-4-1");
  });
  // (3) A PROXY WITH NO KEY IN THE LIST IS FINE: nothing to send, so nothing is refused.
  await withPiiHome({}, async () => {
    await withFake(() => anthropicAnswer(["ok"]), async (srv) => {
      await (await makeProvider(`anthropic:claude-test@${srv.url}`)).generate([user("hi")], []);
      assertEquals(srv.headers[0].get("x-api-key"), null, "no key, no header");
    });
  });
  assertEquals(splitAnthropicSpec("m"), { model: "m", baseUrl: "" });
  assertEquals(splitAnthropicSpec("m@https://u:p@h/x"), { model: "m", baseUrl: "https://u:p@h/x" });
  assertEquals(
    (() => {
      try {
        splitAnthropicSpec("@http://h");
      } catch (e) {
        return e instanceof UsageError;
      }
    })(),
    true,
  );
  assertEquals(
    (() => {
      try {
        splitAnthropicSpec("m@");
      } catch (e) {
        return e instanceof UsageError;
      }
    })(),
    true,
  );
});

// ── retries before the stream ────────────────────────────────────────────────────────────────────

Deno.test("retry: 529, 429 and 500 before the stream are retried; retry-after is honoured EXACTLY up to the 60 s cap; each is a new request to the watchdog", async () => {
  const script = (n: number): Step[] | ReturnType<typeof refuse> =>
    n === 0
      ? refuse(529, "overloaded_error", "Overloaded", { "retry-after": "3" })
      : n === 1
      ? refuse(429, "rate_limit_error", "slow down", { "retry-after-ms": "1500" })
      : n === 2
      ? refuse(500, "api_error", "Internal server error")
      : n === 3
      ? refuse(503, "api_error", "unavailable", { "retry-after": "600" })
      : anthropicAnswer(["finally"]);
  await withFake(script, async (srv) => {
    let restarts = 0;
    // At RATE, not FAST_RATE: at 1000x the requests' own wall time alone covers the backoffs (measured: a
    // mutant sleeping 1 ms still showed 40 s of fake time), and the clock could not tell a sleep from none.
    const { value: turn, lines, took } = await onFakeClock(
      () => aimed(srv).generate([user("hi")], [], { onRestart: () => restarts++ }),
      RATE,
    );
    const slept = announcedWaits(lines);
    // MUTANT: print the retry-after but sleep 1 ms — the notices still read right; the clock does not.
    assertSlept(took, slept);
    assertEquals(turn.text, "finally");
    assertEquals(srv.bodies.length, 5);
    // MUTANT: `backoffMs` ignoring its retryAfter — the first two fail.
    assertEquals(slept[0], 3000);
    assertEquals(slept[1], 1500);
    assert(slept[2] >= 500 && slept[2] <= 8000, `backoff ${slept[2]}`);
    // Past RETRY_AFTER_MAX_MS: the cap, not ten minutes of silence. MUTANT: the cap removed — 600000.
    assertEquals(slept[3], 60_000, `a 600 s retry-after waited ${slept[3]}`);
    assertEquals(restarts, 4);
  });
});

Deno.test("retry: x-should-retry: false is obeyed; a non-transient 4xx is not retried; the budget is finite", async () => {
  await withFake(
    () => refuse(529, "overloaded_error", "Overloaded", { "x-should-retry": "false" }),
    async (srv) => {
      const err = await aimed(srv).generate([user("hi")], []).then(() => null, (e) => e);
      assertStringIncludes(String(err), "529 overloaded_error");
      assertEquals(srv.bodies.length, 1);
    },
  );
  await withFake(() => refuse(404, "not_found_error", "model: claude-nope"), async (srv) => {
    const err = await aimed(srv).generate([user("hi")], []).then(() => null, (e) => e);
    assertStringIncludes(String(err), "404 not_found_error: model: claude-nope");
    assertEquals(srv.bodies.length, 1);
  });
  await withFake(() => refuse(529, "overloaded_error", "Overloaded"), async (srv) => {
    // The SHIPPED budget, on the fake clock: `ATTEMPTS` requests and the backoffs between them.
    const { value: err, lines, took } = await onFakeClock(
      () => aimed(srv).generate([user("hi")], []).then(() => null, (e) => e),
      RATE,
    );
    assertStringIncludes(String(err), "529 overloaded_error: Overloaded");
    assertEquals(srv.bodies.length, ATTEMPTS, ATTEMPTS + " requests in all, and no more");
    assertEquals(announcedWaits(lines).length, ATTEMPTS - 1);
    assertSlept(took, announcedWaits(lines));
  });
});

Deno.test("retry: a connection that cannot be made is retried, then said, naming the URL", async () => {
  const l = Deno.listen({ hostname: "127.0.0.1", port: 0 });
  const port = (l.addr as Deno.NetAddr).port;
  l.close();
  const p = new AnthropicProvider("m", { baseUrl: "http://127.0.0.1:" + port, apiKey: "k" });
  const { value: err, lines, took } = await onFakeClock(
    () => p.generate([user("hi")], []).then(() => null, (e) => e),
    RATE,
  );
  assertStringIncludes(String(err), "could not reach http://127.0.0.1:" + port + "/v1/messages");
  const waits = announcedWaits(lines);
  assertEquals(waits.length, ATTEMPTS - 1, "retried the whole budget, then said");
  assertSlept(took, waits);
});

Deno.test("retry-after: seconds, milliseconds and an HTTP date; the cap is a minute", () => {
  assertEquals(retryAfterMs(new Headers({ "retry-after": "2" })), 2000);
  assertEquals(retryAfterMs(new Headers({ "retry-after-ms": "250", "retry-after": "9" })), 250);
  // An HTTP date is read against the clock: 10 s on it, read at 4 s, is 6 s from now.
  const time = new FakeTime(4_000);
  try {
    assertEquals(
      retryAfterMs(new Headers({ "retry-after": new Date(10_000).toUTCString() })),
      6_000,
    );
  } finally {
    time.restore();
  }
  assertEquals(retryAfterMs(new Headers({ "retry-after": "soon" })), undefined);
  assertEquals(retryAfterMs(new Headers()), undefined);
  assertEquals(RETRY_AFTER_MAX_MS, 60_000);
});

Deno.test("stream: a 200 with no events is said and not retried — a server that does not stream", async () => {
  await withFake(() => [], async (srv) => {
    const err = await aimed(srv).generate([user("hi")], []).then(
      () => null,
      (e) => e,
    );
    assertStringIncludes(String(err), "no stream events");
    assertEquals(srv.bodies.length, 1);
  });
});

// ── cache TTLs: the same rule as Bedrock's cachePoint (tests/bedrock_shape_test.ts "ttl:") ───────────────
// TEST-ONLY: no ANTHROPIC_API_KEY on this machine, so the API's acceptance of these marks is its docs'
// word (1h for the same model families), not a measurement.

/** [message index, ttl] of every cache_control, in wire order; the system prompt's as -1. */
function marksOf(wire: { system: Json[]; messages: Json[] }): [number, unknown][] {
  const out: [number, unknown][] = [];
  for (const b of wire.system) if (b.cache_control) out.push([-1, (b.cache_control as Json).ttl]);
  wire.messages.forEach((m, i) => {
    for (const b of m.content as Json[]) {
      if (b.cache_control) out.push([i, (b.cache_control as Json).ttl]);
    }
  });
  return out;
}

Deno.test("ttl: cache_control carries Bedrock's TTLs at Bedrock's points — stride 1h, moving points 5m", () => {
  // Tail 20, previous tail 18, stride point 16. MUTANT: toAnthropic ignoring "long" — no ttl, fails.
  assertEquals(marksOf(toAnthropic(longTranscript(21), true)), [
    [-1, "1h"],
    [16, "1h"],
    [18, "5m"],
    [20, "5m"],
  ]);
  // Tail ON the stride point 16: a tail, so 5m; the next request marks it 1h below the hit (the upgrade).
  assertEquals(marksOf(toAnthropic(longTranscript(17), true)), [
    [-1, "1h"],
    [14, "5m"],
    [16, "5m"],
  ]);
  assertEquals(marksOf(toAnthropic(longTranscript(19), true)), [
    [-1, "1h"],
    [16, "1h"],
    [18, "5m"],
  ]);
  // The mark's full shape, and never on a thinking block.
  const w = toAnthropic(longTranscript(21), true);
  assertEquals(w.system.at(-1)!.cache_control, { type: "ephemeral", ttl: "1h" });
  const tail = w.messages[20].content as Json[];
  assertEquals(tail.find((b) => b.cache_control)!.type, "text");
  // The same TTL at the same message as Bedrock, over every length.
  for (let n = 1; n <= 40; n++) {
    const t = longTranscript(n);
    const conv = toConverse(t, true);
    const bed: [number, unknown][] = [];
    for (const b of conv.system) if (b.cachePoint) bed.push([-1, (b.cachePoint as Json).ttl]);
    conv.messages.forEach((m, i) => {
      for (const b of m.content as Json[]) {
        if (b.cachePoint) bed.push([i, (b.cachePoint as Json).ttl]);
      }
    });
    assertEquals(marksOf(toAnthropic(t, true)), bed, n + " messages");
  }
});

Deno.test("ttl: without it the body is today's byte for byte", () => {
  for (const n of [1, 9, 17, 21]) {
    const t = longTranscript(n);
    assertEquals(
      JSON.stringify(toAnthropic(t, false)),
      JSON.stringify(toAnthropic(t)),
    );
    assert(!JSON.stringify(toAnthropic(t)).includes('"ttl"'));
  }
  // The order rule holds for a crossing too (the same function Bedrock uses).
  assertEquals([...cacheTtls(cachePositions(18, 15), 18, true)].sort((a, b) => a[0] - b[0]), [
    [14, "1h"],
    [16, "1h"],
    [17, "5m"],
  ]);
});

Deno.test("ttl: the provider marks 1h for a ttl model — every agent's call alike — and never for another", async () => {
  await withFake(() => anthropicAnswer(["ok"]), async (srv) => {
    const t = longTranscript(21);
    const opus = () =>
      new AnthropicProvider("claude-opus-4-5", {
        baseUrl: srv.url,
        apiKey: "sk-test",
        maxTokens: 64,
      });
    await opus().generate(t, []);
    await aimed(srv).generate(t, []);
    const [ttlModel, other] = srv.bodies as { system: Json[]; messages: Json[] }[];
    assertEquals(marksOf(ttlModel), [[-1, "1h"], [16, "1h"], [18, "5m"], [20, "5m"]]);
    // MUTANT: drop "acceptsTtl(this.model)" (pass true) — claude-test's body carries ttl and this fails.
    assertEquals(marksOf(other), [[-1, undefined], [16, undefined], [18, undefined], [
      20,
      undefined,
    ]]);
    assertEquals(
      JSON.stringify({ system: other.system, messages: other.messages }),
      JSON.stringify(toAnthropic(t)),
    );
  });
});

Deno.test("ttl: the 1h part of a write is read from usage.cache_creation", () => {
  const turn = parseMessage({
    content: [{ type: "text", text: "ok" }],
    usage: {
      input_tokens: 4,
      output_tokens: 1,
      cache_creation_input_tokens: 6780,
      cache_creation: { ephemeral_1h_input_tokens: 4916, ephemeral_5m_input_tokens: 1864 },
    },
  });
  assertEquals(turn.usage, { input: 4, output: 1, cacheWrite: 6780, cacheWrite1h: 4916 });
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
