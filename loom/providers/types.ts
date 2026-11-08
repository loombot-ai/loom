import type { AttachmentLimits } from "../repl/sendable.ts";
// A Provider turns the running transcript + tool schemas into the next assistant
// turn (text and/or tool calls). An empty toolCalls list ends the episode.

/**
 * A tool call the model made, as the agent runs it. `arguments` is an OBJECT, not the provider's JSON
 * string, because the object is what the handler checks against its own schema (`worker/agent.ts`
 * `NATIVE_ARGS`) before anything runs.
 */
export interface ToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
  /**
   * Present ONLY when the provider sent an `arguments` string that did not parse. `openai.ts`
   * `parseCompletion` is where it is set, because that is the one adapter that receives the arguments as
   * TEXT — the Messages and Converse APIs return the input already decoded.
   *
   * **A call carrying this is NEVER RUN**, and `arguments` is `{}` only because the field has nowhere else
   * to go: nothing may invent the half of the argument list that never arrived, or a tool needing no
   * argument (`repl_list`, `wait`) would run on arguments the model never sent. `agent.ts` `#dispatch`
   * ANSWERS such a call instead, which is what lets the session carry on — a call with no result at all is
   * refused by the very next request (`rejection.ts` `NO_RESULT`).
   */
  unparsed?: UnparsedArguments;
}

/**
 * What a provider's `arguments` string looked like when it could not be parsed: the model's JSON arrived
 * CUT OFF, which is what the output-token limit and a stream that dies mid-argument produce. Kept as the
 * EVIDENCE (the raw string, and the parser's own words with the position in them) and as the facts the
 * model is told, so it can send the call again in smaller pieces instead of stalling.
 */
export interface UnparsedArguments {
  /** What the provider sent, unchanged — and the only record of it: the transcript stores `{}` instead. */
  raw: string;
  /** The parser's own sentence, which is what names the position (`Unterminated string in JSON at …`). */
  error: string;
  /** `finish_reason`: `length` is the tell that this was the output limit and not something intermittent. */
  finishReason?: string;
}

/**
 * What one turn cost. Optional because a provider may not report it (`scripted` has no
 * notion of tokens), but every real one does and it was being dropped on the floor —
 * leaving "is this agent wasting context?", the question loom exists to answer, measurable
 * only by counting characters.
 */
interface Usage {
  input: number;
  output: number;
  /** Prompt-cache reads, where the provider distinguishes them. Cheap tokens, so a total
   * that hides them makes a well-cached run look as expensive as a cold one. */
  cacheRead?: number;
  /** Tokens written to the cache this turn. Needed with `cacheRead` to reconstruct the CONTEXT
   * size: with caching on, `input` counts only what was billed at full price, so
   * `input + cacheRead + cacheWrite` is what the model actually read. Anything that reasons about
   * context size — compaction — must use the sum, or it sees a few hundred tokens and never fires. */
  cacheWrite?: number;
  /** The part of `cacheWrite` written under a 1-hour TTL (`cache_points.ts` `cacheTtls`), when there
   * was one: Bedrock's `cacheDetails` `[{ttl: "1h", inputTokens}]`, the API's
   * `cache_creation.ephemeral_1h_input_tokens`. Billed at the 1-hour price, the rest at 5 minutes. */
  cacheWrite1h?: number;
}

export interface AssistantTurn {
  text: string;
  toolCalls: ToolCall[];
  usage?: Usage;
  /**
   * The model's THINKING, kept out of `text` and never shown — but sent back on the next turn.
   *
   * **This is an input contract, not a courtesy.** Qwen3.8-27B's own chat template reads
   * `message.reasoning_content` off assistant messages in HISTORY and re-renders it:
   * `'<think>\n' + reasoning_content + '\n</think>\n\n' + content`, and its `preserve_thinking`
   * guard DEFAULTS to preserving — unset means every assistant turn gets the wrapper. Drop the field
   * and the template still emits `<think>\n\n</think>`, so the model reads a history in which it
   * thought nothing, every turn. That is the dangerous shape: no error, no 400, just a steady pull
   * away from thinking that a benchmark would record as the model being worse.
   *
   * An OBJECT rather than a string because Bedrock signs it. Anthropic extended thinking returns
   * `reasoningContent.reasoningText.{text,signature}` and requires the signature back with the block
   * across tool-use turns, so a string field would round-trip the prose and silently lose the proof.
   * `signature` is absent on the OpenAI path, which has no such concept.
   *
   * NOT part of `text`: `text` becomes the handoff, and thinking is not an answer.
   */
  reasoning?: {
    text: string;
    signature?: string;
    /**
     * EVERY thinking block of the turn, verbatim and in order — set only by `anthropic.ts`, and only when
     * `text`/`signature` cannot hold the turn's thinking: more than one block, or a `redacted_thinking`
     * block (its `data` is ciphertext with no text at all). The Messages API requires the thinking of the
     * turn a tool call came from back UNMODIFIED, so keeping only the first block — which is what
     * `text`/`signature` alone could do — would send back a modified sequence. `text`/`signature` stay the
     * FIRST `thinking` block's, so every other reader (and Bedrock, which ignores this) sees what it did.
     */
    // deno-lint-ignore no-explicit-any
    blocks?: Record<string, any>[];
  };
}

// deno-lint-ignore no-explicit-any
export type ChatMessage = Record<string, any>;

/** Per-call options. `signal` is how an interrupt reaches an in-flight HTTP request — there
 * is no other way to stop a turn that is waiting on a model. */
export interface GenerateOptions {
  signal?: AbortSignal;
  /**
   * What this call IS, when it is not an ordinary agent turn. Only compaction sets it.
   *
   * **This exists because "the summariser is the call with no tool schemas" stopped being true.**
   * Compaction is now a FORK of the agent (`worker/compactor.ts`), and a fork must send the parent's
   * exact tool list or it misses the provider's prefix cache — silently, just costing more. So the two
   * kinds of call are no longer distinguishable from the payload at all, and everything that told them
   * apart that way (`ScriptedProvider`, the wedged-summariser backstop test) was keyed on an accident
   * that a performance requirement has now inverted.
   *
   * OUT OF BAND, deliberately: it travels in the options and never reaches the wire, so marking a call
   * cannot perturb one cached byte. Real providers ignore it; a test double routes on it.
   */
  purpose?: "compaction";
  /**
   * Called when THIS call's request actually goes out on the wire. Only a fired turn deadline reads it,
   * to say whether the model was slow or nothing was sent (`TurnDeadlineError`). Optional both ways: a
   * provider that cannot tell does not call it, and the message then claims neither.
   */
  onWire?: () => void;
  /**
   * Called when the SERVICE answered one of this call's requests with a refusal before any stream started
   * — a 503 or 429 the SDK is about to retry, or a transport error — naming it (`"ServiceUnavailableException,
   * HTTP 503"`). The SDK retries these silently, so without this a deadline that fires after nine 503s can
   * only say "no answer came back" (`retry.ts`, `refusedClause`). Optional both ways, like `onWire`.
   */
  onRefused?: (why: string) => void;
  /**
   * Called for EVERY event of the streamed answer — the stall watchdog (`withTurnDeadline`) re-arms on
   * it, so a stall is silence rather than total time (`retry.ts`, `FIRST_EVENT_MS` / `SILENCE_MS`). A
   * provider that does not stream never calls it, and its whole call is then bounded by the first-event
   * bound, which is what a non-streamed call always was.
   */
  onEvent?: () => void;
  /**
   * Called when the provider starts a NEW request inside this call — a retry after the stream failed
   * mid-answer (`withMidStreamRetry`). The watchdog goes back to the first-event bound on it.
   */
  onRestart?: () => void;
}

export interface Provider {
  generate(
    messages: ChatMessage[],
    tools: unknown[],
    opts?: GenerateOptions,
  ): Promise<AssistantTurn>;

  /**
   * Whether this provider's next call will REPORT EVENTS — i.e. whether `GenerateOptions.onEvent` can
   * be expected to fire, and so whether the caller's watchdog gets a silence bound or only a whole-call
   * one (`NONSTREAM_TURN_MS`).
   *
   * OPTIONAL, and `undefined` means "streams", so every existing provider and test double is unchanged.
   * Only a provider that can find itself UNABLE to stream needs to answer: `bedrock.ts` sets it `false`
   * after the service refuses `InvokeModelWithResponseStream`, which is an IAM decision it discovers at
   * runtime rather than a configuration it is given.
   *
   * **Read per turn, not once.** It can flip mid-session, on the first call that gets refused — the
   * agent rebuilds its bound each turn, so the turn after a fallback is the first to be timed correctly
   * (the falling-back turn itself runs under the first-event bound, which is tighter than ideal but is
   * one turn and still completes).
   */
  readonly streams?: boolean;

  /**
   * Throw away whatever transport state this provider memoises, because a deadline just fired.
   *
   * OPTIONAL, and not out of politeness: only a provider that CACHES something across calls has
   * anything to discard. `bedrock.ts` caches its `BedrockRuntimeClient` so the credential chain's
   * memoisation survives between turns, and that cache is exactly what a pre-wire stall gets stuck in
   * — so dropping it is what makes `withTurnDeadline`'s retry a genuinely fresh attempt rather than a
   * second wait on the same wedged resolution (`retry.ts`, `PREWIRE_MS`).
   *
   * The OpenAI provider deliberately does not implement it: no credential chain, no region resolution
   * and no signing — an API key is read from the environment and sent as a header — so it holds no
   * pre-wire state that could wedge. `ScriptedProvider` and test doubles hold none either.
   */
  discardClient?(): void;

  /**
   * The largest image, in bytes and in pixels per side, this provider accepts in one block
   * (`./attachment_limits.ts`). `imageBlock` refuses past it BEFORE a block enters a transcript, because a
   * rejected block re-sent on every later request is a conversation nothing can rescue. REQUIRED: this is
   * the one source of the limits every consumer enforces (`imageBlock`, the repl child's `read()`, a
   * loombot paste), so no consumer has an "absent" to interpret. A test double declares them too.
   */
  readonly attachmentLimits: AttachmentLimits;
}
