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
import { js, run, TEST_LIMITS } from "./rollout_fixtures.ts";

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
  for (const form of [SIN, "123 456 7890", "1234567890"]) {
    assert(!text.includes(form), "the provider was handed " + form);
  }
  // THE TRANSCRIPT HOLDS THE MARKER TOO (`worker/agent.ts` `#push` masks every message as it enters): what
  // is stored is what was sent, and the trace that can be uploaded holds the marker.
  assertStringIncludes(JSON.stringify(root!.transcript), "[[masked sin]]");
  assert(
    !JSON.stringify(root!.transcript).includes(SIN),
    "the stored transcript carried the value",
  );

  // (2) TWO SHAPES BUILT FROM THAT ARRAY. Messages: a system block and a messages array.
  const srv = fakeAnthropicStream(() => anthropicAnswer(["ok"]));
  try {
    const p = new AnthropicProvider("claude-test", {
      baseUrl: srv.url,
      apiKey: "sk-test",
      maxTokens: 64,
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

Deno.test("pii: a value a TOOL prints is masked in the stored transcript and in the trace on disk", async () => {
  // MASKING IS AT THE ENTRY (`worker/agent.ts` `#push`): a value a shell prints into a tool result is stored
  // as `[[masked <name>]]`, so the transcript - and the trace.jsonl that can be uploaded - never hold it.
  const VALUE = "Ab1!Ab1!Ab1!";
  const home = await scratchDir("loom-pii-entry-");
  await Deno.mkdir(join(home, ".loom"), { recursive: true });
  await Deno.writeTextFile(
    join(home, ".loom", "pii.json"),
    JSON.stringify([{ name: "pw", literal: VALUE }]) + "\n",
  );
  let root: AgentWorker | undefined;
  // THE TOOL PRINTS THE VALUE, built in pieces so the CODE in the tool call's arguments does not carry it
  // (`redactMessage` masks `content` and `meta`, not `tool_calls`) - the case here is the value arriving in
  // a TOOL RESULT.
  await run([
    js('return "pw: " + ["Ab1", "Ab1", "Ab1"].join("!") + "!"'),
    { final: "done" },
  ], {
    task: "ask the repl what the password is",
    afterStart: (r) => root = r,
    rollout: { home },
  });

  const tools = root!.transcript.filter((m) => m.role === "tool");
  assertEquals(tools.length >= 1, true, "a tool message is in the transcript");
  assert(
    !JSON.stringify(tools).includes(VALUE),
    "the tool result stored in the transcript carried the value",
  );
  assertStringIncludes(JSON.stringify(tools), "[[masked pw]]");

  // THE TRACE ON DISK IS THAT SAME TRANSCRIPT, and it is what a person uploads.
  const trace = await Deno.readTextFile(join(root!.logDir, "trace", "trace.jsonl"));
  assertStringIncludes(trace, "[[masked pw]]");
  assert(!trace.includes(VALUE), "the trace on disk carried the value");
});

Deno.test("pii: the SYSTEM PROMPT is masked as it enters the transcript", async () => {
  // THE CONSTRUCTOR MASKS IT LIKE ANY OTHER MESSAGE (`#push`): delete that and this goes red.
  // The phrase is one the built prompt always carries (`worker/system_prompt.ts` `TURNS`).
  const PHRASE = "waiting does not end your turn";
  const home = await scratchDir("loom-pii-system-");
  await Deno.mkdir(join(home, ".loom"), { recursive: true });
  await Deno.writeTextFile(
    join(home, ".loom", "pii.json"),
    JSON.stringify([{ name: "phrase", literal: PHRASE }]) + "\n",
  );
  const provider = new Recorded();
  let root: AgentWorker | undefined;
  await run([], {
    task: "say hello",
    afterStart: (r) => root = r,
    rollout: { home, provider: provider as never },
  });
  const system = String(root!.transcript[0].content);
  assertStringIncludes(system, "[[masked phrase]]");
  assert(!system.includes(PHRASE), "the system prompt in the transcript carried the phrase");
  const sent = JSON.stringify(provider.seen[0]);
  assert(!sent.includes(PHRASE), "the system prompt handed to the provider carried the phrase");
});
removeScratchAtEnd();
