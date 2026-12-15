// A TURN THAT SPENT THE WHOLE OUTPUT CAP ON REASONING is re-drawn once, not fatal — and only that one.
//
// Seen on a long agentic puzzle task (Bedrock, a Sonnet-class model with adaptive reasoning, the 32768
// default cap): one turn came back `stopReason: max_tokens` with a reasoning block and nothing else, the
// parser threw its empty-turn error, and the task run ended `failed` after 273 s. These tests pin the three
// halves of the fix: the parsers name that case (`ReasoningOnlyTurn`) and no other, the agent sends the same
// request again and carries on, and a model that does it every time still ends the run, after a bounded
// number of attempts, with the provider's own sentence.
import { assert, assertEquals, assertInstanceOf, assertStringIncludes } from "@std/assert";
import { existsSync } from "@std/fs";
import { join } from "@std/path";
import { parseTurn } from "../loom/providers/bedrock.ts";
import { parseMessage } from "../loom/providers/anthropic.ts";
import { parseCompletion } from "../loom/providers/openai.ts";
import { REASONING_RETRIES, ReasoningOnlyTurn } from "../loom/providers/retry.ts";
import { ContentRefusal } from "../loom/providers/rejection.ts";
import { ScriptedProvider } from "../loom/providers/scripted.ts";
import { DEFAULT_MAX_CONTEXT, Rollout } from "../loom/worker/rollout.ts";
import type { AssistantTurn, GenerateOptions } from "../loom/providers/types.ts";
import { ttlFloor } from "./rollout_fixtures.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

/** What a parser throws, or a failure if it returned. */
function thrown(f: () => unknown): unknown {
  try {
    f();
  } catch (e) {
    return e;
  }
  throw new Error("expected a throw, got a turn");
}

// ---- the parsers: the one case gets its own class, every other empty turn keeps its plain Error ----

const reasoningBlock = { reasoningContent: { reasoningText: { text: "", signature: "sig" } } };

Deno.test("bedrock parseTurn: reasoning-only at max_tokens is a ReasoningOnlyTurn carrying the billed usage", () => {
  const e = thrown(() =>
    parseTurn({
      output: { message: { content: [reasoningBlock] } },
      stopReason: "max_tokens",
      usage: { inputTokens: 12, outputTokens: 32768, cacheReadInputTokens: 90000 },
    }, 32768)
  );
  assertInstanceOf(e, ReasoningOnlyTurn);
  // The existing sentence, unchanged: what a person reads if the retry does not save the turn.
  assertStringIncludes(e.message, "bedrock returned an empty turn (stopReason: max_tokens)");
  assertStringIncludes(e.message, "only reasoning (32768 output tokens)");
  assertStringIncludes(e.message, "raise --max-tokens above 32768");
  assertEquals(e.usage, { input: 12, output: 32768, cacheRead: 90000 });
});

Deno.test("bedrock parseTurn: every OTHER empty turn is still a plain Error, and a refusal still a ContentRefusal", () => {
  // At the cap with NO reasoning — the 512-token default trap: nothing was thought, a re-draw buys nothing.
  const noReasoning = thrown(() =>
    parseTurn({ output: { message: { content: [] } }, stopReason: "max_tokens" })
  );
  assert(!(noReasoning instanceof ReasoningOnlyTurn), "no reasoning, so not the re-drawable case");
  assertStringIncludes((noReasoning as Error).message, "--max-tokens");
  // Reasoning only, but the model STOPPED on its own: not the cap.
  const ended = thrown(() =>
    parseTurn({ output: { message: { content: [reasoningBlock] } }, stopReason: "end_turn" })
  );
  assert(!(ended instanceof ReasoningOnlyTurn), "end_turn is not the cap");
  assertStringIncludes((ended as Error).message, "empty turn (stopReason: end_turn)");
  // A refusal that arrives as reasoning only is still a refusal, never re-sent.
  const refused = thrown(() =>
    parseTurn({
      output: { message: { content: [reasoningBlock] } },
      stopReason: "content_filtered",
    })
  );
  assertInstanceOf(refused, ContentRefusal);
});

Deno.test("anthropic parseMessage: thinking-only at max_tokens is a ReasoningOnlyTurn; others unchanged", () => {
  const e = thrown(() =>
    parseMessage({
      content: [{ type: "thinking", thinking: "", signature: "sig" }],
      stop_reason: "max_tokens",
      usage: { input_tokens: 5, output_tokens: 32768, cache_read_input_tokens: 700 },
    }, 32768)
  );
  assertInstanceOf(e, ReasoningOnlyTurn);
  assertStringIncludes(e.message, "anthropic returned an empty turn (stop_reason: max_tokens)");
  assertStringIncludes(e.message, "only thinking (32768 output tokens)");
  assertEquals(e.usage, { input: 5, output: 32768, cacheRead: 700 });

  const noThinking = thrown(() => parseMessage({ content: [], stop_reason: "max_tokens" }));
  assert(!(noThinking instanceof ReasoningOnlyTurn));
  assertStringIncludes((noThinking as Error).message, "empty turn (stop_reason: max_tokens)");
  const ended = thrown(() =>
    parseMessage({
      content: [{ type: "thinking", thinking: "x", signature: "s" }],
      stop_reason: "end_turn",
    })
  );
  assert(!(ended instanceof ReasoningOnlyTurn));
  const refused = thrown(() =>
    parseMessage({ content: [{ type: "thinking", thinking: "x" }], stop_reason: "refusal" })
  );
  assertInstanceOf(refused, ContentRefusal);
});

Deno.test("openai parseCompletion: reasoning-only at finish_reason length is a ReasoningOnlyTurn; others unchanged", () => {
  const completion = (finish: string, reasoning?: string) => ({
    choices: [{ finish_reason: finish, message: { role: "assistant", content: null, reasoning } }],
    usage: {
      prompt_tokens: 100,
      completion_tokens: 4096,
      prompt_tokens_details: { cached_tokens: 60 },
    },
  });
  const e = thrown(() => parseCompletion(completion("length", "thinking...")));
  assertInstanceOf(e, ReasoningOnlyTurn);
  assertStringIncludes(e.message, "openai returned an empty turn (finish_reason: length)");
  assertEquals(e.usage, { input: 40, output: 4096, cacheRead: 60 });
  const noReasoning = thrown(() => parseCompletion(completion("length")));
  assert(!(noReasoning instanceof ReasoningOnlyTurn));
  const stopped = thrown(() => parseCompletion(completion("stop", "thinking...")));
  assert(!(stopped instanceof ReasoningOnlyTurn));
});

// ---- the agent: re-drawn once, then a bounded, clear failure ----

/** `ScriptedProvider`, counting the calls that were actually made. */
class Counted extends ScriptedProvider {
  calls = 0;
  override generate(m?: unknown, t?: unknown, o?: GenerateOptions): Promise<AssistantTurn> {
    if (o?.purpose !== "compaction") this.calls++;
    return super.generate(m, t, o);
  }
}

const exhausted = () =>
  new ReasoningOnlyTurn(
    "bedrock returned an empty turn (stopReason: max_tokens) — no text and no tool call, only " +
      "reasoning (32768 output tokens); raise --max-tokens above 32768",
    { input: 10, output: 32768, cacheRead: 5000 },
  );

const lines = (path: string) =>
  Deno.readTextFileSync(path).trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));

async function taskRun(provider: Counted) {
  const workdir = await scratchDir("loom-reasoning-only-");
  const runDir = join(workdir, "run-20261215T000000");
  const rollout = new Rollout({
    workdir,
    logDir: runDir,
    maxContext: DEFAULT_MAX_CONTEXT,
    maxProcesses: 8,
    replWaitMs: 30_000,
    rolloutTtlSec: ttlFloor(60),
    // A TASK run, the one the bug ended: a provider error there is fatal (`fatalOnProviderError`).
    task: "ROOT: solve the puzzle",
    provider,
  });
  try {
    const result = await rollout.run();
    const usage = join(runDir, "root", "trace", "usage.jsonl");
    return { result, usage: existsSync(usage) ? lines(usage) : [] };
  } finally {
    await rollout.close();
    await Deno.remove(workdir, { recursive: true }).catch(() => {});
  }
}

Deno.test("agent: a reasoning-only turn at the cap is sent again and the task completes", async () => {
  const provider = new Counted([
    { throws: exhausted() },
    { final: "solved", usage: { input: 10, output: 900, cacheRead: 5000, cacheWrite: 0 } },
  ]);
  const { result, usage } = await taskRun(provider);
  assertEquals(result.outcome, "completed", "the run survives the reasoning-only turn");
  assertEquals(result.exitCode, 0);
  assertEquals(result.finalText, "solved");
  assertEquals(provider.calls, 2, "exactly one re-draw");
  // BOTH attempts are lines, and the wasted one carries what it was billed.
  assertEquals(usage.length, 2);
  assertEquals(usage[0].status, "error");
  assertEquals(usage[0].error, "ReasoningOnlyTurn");
  assertEquals(usage[0].output, 32768, "the reasoning tokens were billed, so they are recorded");
  assertEquals(usage[0].attempt, 1);
  assertEquals(usage[1].status, "ok");
  assertEquals(usage[1].attempt, 2);
  assertEquals(usage[1].retryOf, 1);
});

Deno.test("agent: a model that does it every time ends the run after a bounded number of attempts, saying so", async () => {
  const provider = new Counted([
    { throws: exhausted() },
    { throws: exhausted() },
    { throws: exhausted() },
    { final: "never reached" },
  ]);
  const { result, usage } = await taskRun(provider);
  assertEquals(result.outcome, "failed");
  assertEquals(result.exitCode, 1);
  assertEquals(provider.calls, REASONING_RETRIES + 1, "bounded: no call past the retry budget");
  assertEquals(usage.length, REASONING_RETRIES + 1);
  const said = JSON.stringify(result.handoffs) + result.finalText;
  assertStringIncludes(
    said,
    "raise --max-tokens above 32768",
    "the provider's own sentence survives",
  );
  assertStringIncludes(said, `the same on all ${REASONING_RETRIES + 1} attempts`);
});

Deno.test("agent: any other empty turn still fails the task on the first attempt", async () => {
  const provider = new Counted([
    {
      throws: new Error(
        "bedrock returned an empty turn (stopReason: end_turn) — no text and no tool call",
      ),
    },
    { final: "never reached" },
  ]);
  const { result } = await taskRun(provider);
  assertEquals(result.outcome, "failed");
  assertEquals(provider.calls, 1, "not re-sent");
  assertStringIncludes(JSON.stringify(result.handoffs) + result.finalText, "stopReason: end_turn");
});

Deno.test("agent: a content refusal is still not re-sent and still ends as refused", async () => {
  const provider = new Counted([
    { throws: new ContentRefusal("bedrock", "stopReason: content_filtered") },
    { final: "never reached" },
  ]);
  const { result } = await taskRun(provider);
  assertEquals(result.outcome, "refused");
  assertEquals(provider.calls, 1);
});

// THE TEMP DIRS THIS FILE MADE GO WITH IT (`fixtures/scratch.ts`): the LAST declaration in the file.
removeScratchAtEnd();
