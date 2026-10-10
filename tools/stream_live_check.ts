/**
 * LIVE check of the streamed Bedrock turn against the non-streamed one, same request, real service.
 *
 *     deno run -A tools/stream_live_check.ts [modelId]      (default us.anthropic.claude-opus-5)
 *
 * For a SHORT answer (one exact tool call) and a LONG one (prose, then a ~40-line tool call): the
 * provider's streamed `generate`, and a non-streamed `ConverseCommand` carrying the byte-identical
 * request body, parsed by the same `parseTurn`. Sampling makes two calls differ in their words, so what
 * is compared is every field's PRESENCE AND TYPE — and, for the short case, the tool arguments exactly.
 * Then a ROUND TRIP: the streamed turn, summarised reasoning and signature included, sent back with a
 * tool result, which the service must accept. Also prints each streamed call's first-event time, worst
 * gap and event count — the numbers `FIRST_EVENT_MS` / `SILENCE_MS` are argued from. Costs a few cents.
 */
import { BedrockRuntimeClient, ConverseCommand } from "@aws-sdk/client-bedrock-runtime";
import {
  BedrockProvider,
  parseTurn,
  streamingFields,
  toConverse,
} from "../loom/providers/bedrock.ts";
import { awsCredentials, resolveRegion } from "../loom/providers/aws_creds.ts";
import type { AssistantTurn, ChatMessage } from "../loom/providers/types.ts";

const model = Deno.args[0] ?? "us.anthropic.claude-opus-5";
const tools = [{
  name: "js",
  description: "Run JavaScript and return what it prints.",
  parameters: { type: "object", properties: { code: { type: "string" } }, required: ["code"] },
}];
const CASES: Record<string, string> = {
  short: "Call the js tool with exactly this code and nothing else: console.log(6*7)",
  long: "Explain in about 150 words how a hash map works, then call the js tool with code that " +
    "implements a tiny hash map with separate chaining and tests it (about 40 lines).",
};

function shape(t: AssistantTurn) {
  return {
    text: typeof t.text,
    hasText: t.text.length > 0,
    toolCalls: t.toolCalls.map((c) => ({
      name: c.name,
      argKeys: Object.keys(c.arguments).sort(),
      id: typeof c.id,
    })),
    reasoning: t.reasoning
      ? { text: typeof t.reasoning.text, signature: typeof t.reasoning.signature }
      : undefined,
    usageKeys: Object.keys(t.usage ?? {}).sort(),
  };
}

async function nonStreamed(messages: ChatMessage[]): Promise<AssistantTurn> {
  // The body `BedrockProvider.generate` sends, built by the same functions.
  const { system, messages: conv } = toConverse(messages, new WeakMap());
  // deno-lint-ignore no-explicit-any
  const body: Record<string, any> = {
    modelId: model,
    messages: conv,
    inferenceConfig: { maxTokens: BedrockProvider.DEFAULT_MAX_TOKENS },
    toolConfig: {
      tools: tools.map((t) => ({
        toolSpec: { name: t.name, description: t.description, inputSchema: { json: t.parameters } },
      })),
    },
  };
  if (system.length) body.system = system;
  const f = streamingFields(model);
  if (Object.keys(f).length) body.additionalModelRequestFields = f;
  const client = new BedrockRuntimeClient({
    region: await resolveRegion(),
    credentials: awsCredentials(),
  });
  return parseTurn(await client.send(new ConverseCommand(body as never)) as never);
}

const report: Record<string, unknown> = { model };
const provider = new BedrockProvider(model);
// A system prompt past the cache minimum, so the cache fields are exercised: the WARM-UP call writes the
// cache through the streamed path (`cacheWrite`), and both compared calls then read it (`cacheRead`).
const sys = {
  role: "system",
  content: "You are a coding agent. Nonce " + crypto.randomUUID() + "\n" +
    "Background you may ignore: the quick brown fox jumps over the lazy dog. ".repeat(700),
};
const warm = await provider.generate([sys, { role: "user", content: "Say ok." }], tools);
report.warmUpUsage = warm.usage;
for (const [name, prompt] of Object.entries(CASES)) {
  const messages: ChatMessage[] = [sys, { role: "user", content: prompt }];
  let first: number | undefined, last = 0, worst = 0, events = 0;
  const t0 = performance.now();
  const streamed = await provider.generate(messages, tools, {
    onEvent: () => {
      const now = performance.now() - t0;
      if (first === undefined) first = now;
      else worst = Math.max(worst, now - last);
      last = now;
      events++;
    },
  });
  const total = performance.now() - t0;
  const plain = await nonStreamed(messages);
  const [a, b] = [shape(streamed), shape(plain)];
  const same = JSON.stringify(a) === JSON.stringify(b);
  report[name] = {
    sameShape: same,
    ...(same ? { shape: a } : { streamed: a, nonStreamed: b }),
    ...(name === "short"
      ? {
        argsEqual: JSON.stringify(streamed.toolCalls[0]?.arguments) ===
          JSON.stringify(plain.toolCalls[0]?.arguments),
        args: streamed.toolCalls[0]?.arguments,
      }
      : {}),
    streamedUsage: streamed.usage,
    nonStreamedUsage: plain.usage,
    reasoningChars: {
      streamed: streamed.reasoning?.text.length ?? 0,
      nonStreamed: plain.reasoning?.text.length ?? 0,
    },
    timing: {
      firstEventMs: Math.round(first ?? -1),
      worstGapMs: Math.round(worst),
      events,
      totalMs: Math.round(total),
    },
  };
  if (name === "long" && streamed.toolCalls.length) {
    // The round trip: the streamed turn as the agent records it, plus a tool result.
    const c = streamed.toolCalls[0];
    const back = await provider.generate([
      ...messages,
      {
        role: "assistant",
        content: streamed.text,
        ...(streamed.reasoning ? { reasoning: streamed.reasoning } : {}),
        tool_calls: streamed.toolCalls.map((t) => ({
          id: t.id,
          type: "function",
          function: { name: t.name, arguments: JSON.stringify(t.arguments) },
        })),
      },
      { role: "tool", tool_call_id: c.id, content: "all tests passed" },
    ], tools);
    report.roundTrip = {
      accepted: true,
      text: back.text.slice(0, 120),
      toolCalls: back.toolCalls.length,
    };
  }
}
console.log(JSON.stringify(report, null, 1));
