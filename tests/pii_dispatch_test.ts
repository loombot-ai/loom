// THE HOOK AT THE WIRE: a value registered in `~/.loom/pii.json` never reaches a provider.
//
// TWO CLAIMS, and they are different ones. First, the message array the TURN LOOP hands
// `provider.generate` is already masked - one place, `worker/agent.ts`'s loop, so no adapter has a hook of
// its own. Second, what the ADAPTERS build from that array carries the placeholder, for two providers that
// shape a request differently (Messages `{system, messages}` against chat-completions `{messages}`), and
// for the Converse fold Bedrock uses, which is a pure function.
//
// The array asserted here is the REAL one: a whole `Rollout` runs on a scratch home with a provider that
// records what it was handed.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { join } from "@std/path";
import { toConverse } from "../loom/providers/bedrock.ts";
import { AnthropicProvider } from "../loom/providers/anthropic.ts";
import { OpenAIProvider } from "../loom/providers/openai.ts";
import type { ChatMessage, GenerateOptions, Provider } from "../loom/providers/types.ts";
import type { AttachmentLimits } from "../loom/repl/sendable.ts";
import type { AgentWorker } from "../loom/worker/agent.ts";
import {
  anthropicAnswer,
  completionSseResponse,
  fakeAnthropicStream,
} from "./fixtures/fake_streams.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";
import { run, TEST_LIMITS } from "./rollout_fixtures.ts";

const HOME = await scratchDir("loom-pii-wire-");
/** The value on the letter, in the one spelling this test registers and the flat one it also covers. */
const SIN = "123-456-7890";

/** The one thing this provider does: keep every message array it was handed. */
class Recorded implements Provider {
  readonly attachmentLimits: AttachmentLimits = TEST_LIMITS;
  readonly seen: ChatMessage[][] = [];
  generate(messages: ChatMessage[], _tools: unknown[], _opts?: GenerateOptions) {
    this.seen.push(structuredClone(messages) as ChatMessage[]);
    return Promise.resolve({ text: "read it, I do not need the number", toolCalls: [] });
  }
}

/** A `/chat/completions` that records the body it was sent and answers with one plain turn. */
function fakeOpenAI() {
  const seen: unknown[] = [];
  const server = Deno.serve({ port: 0, hostname: "127.0.0.1", onListen: () => {} }, async (req) => {
    seen.push(await req.json());
    return completionSseResponse({
      choices: [{ message: { role: "assistant", content: "ok" } }],
    });
  });
  return {
    seen,
    url: `http://127.0.0.1:${server.addr.port}/v1`,
    stop: () => server.shutdown(),
  };
}

Deno.test("pii: the array a provider is handed is masked, and so is the request each adapter builds", async () => {
  await Deno.mkdir(join(HOME, ".loom"), { recursive: true });
  await Deno.writeTextFile(
    join(HOME, ".loom", "pii.json"),
    JSON.stringify([{ name: "sin", literal: SIN }]) + "\n",
  );

  const provider = new Recorded();
  let root: AgentWorker | undefined;
  await run([], {
    task: `the letter says the SIN is ${SIN} - what is it about`,
    afterStart: (r) => root = r,
    rollout: { home: HOME, provider: provider as never },
  });

  // (1) THE DISPATCH POINT. What `provider.generate` was handed has no SIN in it, in any spelling.
  assertEquals(provider.seen.length >= 1, true, "the harness made at least one turn");
  const sent = provider.seen[0];
  const text = JSON.stringify(sent);
  assertStringIncludes(text, "[[masked sin]]");
  for (const form of [SIN, "123 456 7890", "1234567890", "123.456.7890", "(123) 456-7890"]) {
    assert(!text.includes(form), "the provider was handed " + form);
  }
  // The TRANSCRIPT keeps it: the mask is what leaves, not what happened.
  assertStringIncludes(JSON.stringify(root!.transcript), SIN);

  // (2) TWO SHAPES BUILT FROM THAT ARRAY. Messages: a system block and a messages array.
  const srv = fakeAnthropicStream(() => anthropicAnswer(["ok"]));
  try {
    const p = new AnthropicProvider("claude-test", {
      baseUrl: srv.url,
      apiKey: "sk-test",
      maxTokens: 64,
      attempts: 1,
    });
    await p.generate(sent, []);
    assertEquals(srv.bodies.length, 1);
    const body = JSON.stringify(srv.bodies[0]);
    assertStringIncludes(body, "[[masked sin]]");
    assert(!body.includes(SIN), "the Anthropic request body carried the value");
  } finally {
    await srv.close();
  }

  // chat-completions: one `messages` array of role/content, the system prompt flattened into it.
  const openai = fakeOpenAI();
  try {
    await new OpenAIProvider("qwen-test", openai.url, "sk-test").generate(sent, []);
    assertEquals(openai.seen.length, 1);
    const body = JSON.stringify(openai.seen[0]);
    assertStringIncludes(body, "[[masked sin]]");
    assert(!body.includes(SIN), "the OpenAI request body carried the value");
  } finally {
    await openai.stop();
  }

  // Converse: `{system, messages}` with the text in the same place Bedrock reads it.
  const converse = toConverse(sent);
  const converseText = JSON.stringify(converse);
  assertStringIncludes(converseText, "[[masked sin]]");
  assert(!converseText.includes(SIN), "the Converse request carried the value");
});

removeScratchAtEnd();
