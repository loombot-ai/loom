/**
 * A request the provider REFUSED AS INVALID.
 *
 * **Why this is its own error.** Every other provider failure is about the moment: a throttle, an expired
 * credential, a dead connection. Retrying later can fix those, and loom already does (`retry.ts`). A
 * validation error is about the CONTENT, and the content is the transcript — which every later request
 * re-sends. So one refused block makes the whole conversation unrecoverable: the rescue message rides
 * behind it and is refused too (`~/.loom/library/fixing-loom-while-running-it`, measured). The way out is
 * to change the history, which the agent does (`worker/agent.ts` `#repair`).
 *
 * So an adapter throws this, and only for a status that means "your request is wrong" — see
 * `isInvalidStatus`. `message` is the provider's own, unchanged, so the failure a person reads is word for
 * word what it was.
 *
 * **No adapter says WHICH block.** It used to (a culprit per measured refusal shape, a 1-based/0-based
 * path reader, a fallback that set aside every attachment), and the location was where the WebArena runs
 * died: Converse's `messages.18.member.content.2` is 1-based, was read as 0-based, named the tool RESULT
 * instead of the dotted tool CALL, and the repair swapped a placeholder for a placeholder 5,347 times. The
 * agent now rewrites what the refused request ADDED as text (`../refused_turn.ts`), which needs no
 * location at all; the only thing an adapter still classifies is `tooLong`, because a request that is too
 * LONG is cured by compaction and never by a rewrite (the same text is just as long).
 */

import type { ChatMessage } from "./types.ts";

export class ProviderRejection extends Error {
  override name = "ProviderRejection";
  constructor(
    /** The provider's own words, unchanged — what a person saw before this class existed. */
    message: string,
    readonly provider: string,
    readonly status: number,
    options?: { cause?: unknown },
  ) {
    super(message, options);
  }
  /** The request was refused for its LENGTH, not its content: compaction cures it, a rewrite cannot. */
  get tooLong(): boolean {
    return isTooLong(this.message);
  }
}

/**
 * A refusal that is about the request's LENGTH, in each provider's measured or documented words:
 *
 *     bedrock    "Input is too long for requested model." (ValidationException, 400)
 *     anthropic  "prompt is too long: 205000 tokens > 200000 maximum" (invalid_request_error); and, on
 *                the Messages API and Bedrock's Claude alike, "input length and `max_tokens` exceed
 *                context limit: 198000 + 8192 > 200000, decrease input length or `max_tokens` and try
 *                again" (also a 400 invalid_request_error)
 *     openai     "This model's maximum context length is 128000 tokens. However, your messages resulted
 *                in 130000 tokens..." (`context_length_exceeded`); vLLM and SiliconFlow say the same with
 *                "maximum context length" / "longer than the model's context length"
 *     others     "... exceeds the context window", "The input token count (1100000) exceeds the maximum
 *                number of tokens allowed (1048576)" (Gemini-style), "... exceeds maximum input length"
 *
 * A miss is expensive: an unrecognised length refusal goes down the REWRITE path, the whole history is
 * turned into text for nothing, and the turn fails anyway.
 *
 * Words, not a field, because none of the three gives this its own status or type: it is a 400 like every
 * other validation error. Read FIRST by the agent, so a too-long history is compacted, never rewritten — a
 * rewrite keeps the text, so the retry would be exactly as long (and Bedrock's sentence names no block,
 * which is how the old fallback came to set aside every attachment for it).
 */
export function isTooLong(message: string): boolean {
  return new RegExp(
    [
      "input is too long",
      "prompt is too long",
      "context.length",
      "context limit",
      "context window",
      "too many (input )?tokens",
      "exceeds? (the )?maximum (number of )?(input )?(tokens|input length)",
    ].join("|"),
    "i",
  ).test(message);
}

/**
 * The provider REFUSED THIS CONTENT — a safety filter or classifier stopped the turn — as ONE loom-level
 * outcome, whichever provider said it and however it spelled it:
 *
 *     bedrock    Converse `stopReason` `content_filtered` or `guardrail_intervened` (the API reference's
 *                StopReason values; both arrive on an HTTP 200, the first as an empty turn)
 *     anthropic  Messages `stop_reason: "refusal"`, with `stop_details` naming the category — also an
 *                HTTP 200, possibly after partial text ("Streaming refusals", Anthropic docs)
 *     openai     `finish_reason: "content_filter"`; a 400 whose `error.code` is `content_filter` (Azure
 *                OpenAI filtering the prompt); a message whose `refusal` is set and says nothing else
 *
 * **Why it is its own error and not a `ProviderRejection` or a transient failure.** The request is not
 * malformed — no block can be taken out to fix it, so quarantine has nothing to do — and it is not about
 * the moment either: the same content is refused again. Measured on Bedrock: 12 of 12 trials of one eval
 * filtered, and a reworded version filtered too; Anthropic's docs say re-sending "will result in continued
 * refusals". So nothing retries it: the provider layer throws this from its PARSER (after every retry
 * loop), the agent's quarantine path ignores it, and the agent says so in one notice (`refusalNotice`)
 * and parks like any other provider error — or, in a task run, ends with the distinct outcome `refused`
 * (`RolloutResult.outcome`, exit 3), so an eval counts it as a refusal and not as a wrong answer.
 *
 * Decided by Xiaohu, 2026-09-28 (session review item 7, open decisions item 2(b)).
 */
export class ContentRefusal extends Error {
  override name = "ContentRefusal";
  constructor(
    readonly provider: string,
    /** The provider's own signal, as `field: value` — `stopReason: content_filtered`. */
    readonly signal: string,
    /** What the provider said about it, when it said anything (Anthropic's `stop_details`). */
    readonly detail?: string,
  ) {
    super(provider + " refused this content (" + signal + ")" + (detail ? ": " + detail : ""));
  }
}

/**
 * The notice a refusal gets — in the conversation, in the handoff a parent reads, on a task's stderr.
 * Says the three things the evidence says a reader needs: it was the PROVIDER refusing this content (not
 * loom failing, not the network), it was deliberately not retried, and "continue" would resend the very
 * content that was refused — so the way on is to rephrase or change the request.
 */
export function refusalNotice(e: ContentRefusal): string {
  return "[loom] the provider refused this content — " + e.message + ". Not retried: the same " +
    'request is refused again. Saying "continue" resends the same content, so rephrase or change ' +
    "the request (or drop what triggered it) instead.";
}

/**
 * The statuses that mean the REQUEST is wrong, as opposed to the moment. 400 is every validation error
 * both services return (Bedrock's `ValidationException` measured live on eight poisoned shapes; OpenAI's
 * `invalid_request_error`), 413 is a body too large, 422 an unprocessable one. NOT 401/403 (credentials),
 * 408 (timeout), 429 (throttling) or 5xx (their side): each can succeed unchanged later, and taking a
 * block out of the history for one of those would destroy content to fix nothing.
 */
export function isInvalidStatus(status: unknown): boolean {
  return status === 400 || status === 413 || status === 422;
}

export const NO_RESULT = "[loom] no result was recorded for this call";

/**
 * THE PROVIDER-SIDE PAIRING GUARD: every tool call answered, every tool result answering a call — in the
 * REQUEST, never the transcript.
 *
 * Both services refuse a history that breaks the pairing (Converse measured: "`tool_use` ids were found
 * without `tool_result` blocks immediately after" / "The number of toolResult blocks ... exceeds"), and
 * the guards that exist are UPSTREAM: `sessions.ts` `trim` drops a trailing unanswered turn on resume,
 * `compact.ts` never cuts between a call and its result. Neither covers a pairing broken in the MIDDLE
 * of a history — `trim` looks only at the last tool-call turn — nor a session an older loom wrote, nor
 * a caller that never goes through them. This is the one place that knows the wire rule, so it holds
 * whatever reached it.
 *
 *     a call with no result right after it     gets a result saying none was recorded (`NO_RESULT`)
 *     a result that answers no call before it   becomes a user message carrying the same content,
 *                                              labelled, so nothing the model was told is dropped
 *
 * Returns the input ARRAY ITSELF when nothing needed repair, so the common case costs one scan and the
 * request is byte-identical to what it was. `origin[i]` is the transcript index each output message
 * came from (-1 for a synthesised result); `rewritten` holds the output indices whose CONTENT was
 * re-shaped, where a block index from the wire no longer names a transcript block.
 */
export function pairToolCalls(
  messages: ChatMessage[],
): { messages: ChatMessage[]; origin: number[]; rewritten: Set<number> } {
  const out: ChatMessage[] = [];
  const origin: number[] = [];
  const rewritten = new Set<number>();
  let changed = false;
  const push = (m: ChatMessage, from: number, reshaped = false) => {
    if (reshaped) rewritten.add(out.length);
    out.push(m);
    origin.push(from);
  };
  const stray = (m: ChatMessage, from: number) => {
    changed = true;
    const head = `[loom] a tool result that answers no call (id ${m.tool_call_id ?? "?"}):`;
    push(
      {
        role: "user",
        content: typeof m.content === "string"
          ? `${head}\n${m.content}`
          : [{ type: "text", text: head }, ...(m.content ?? [])],
      },
      from,
      true,
    );
  };
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    if (m.role === "tool") {
      stray(m, i);
      continue;
    }
    push(m, i);
    const calls: { id: string }[] = m.role === "assistant" ? m.tool_calls ?? [] : [];
    if (!calls.length) continue;
    const open = new Set(calls.map((c) => c.id));
    const strays: number[] = [];
    let j = i + 1;
    for (; j < messages.length && messages[j].role === "tool"; j++) {
      if (open.delete(messages[j].tool_call_id)) push(messages[j], j);
      else strays.push(j);
    }
    for (const c of calls) {
      if (!open.has(c.id)) continue;
      open.delete(c.id);
      changed = true;
      push({ role: "tool", tool_call_id: c.id, content: NO_RESULT }, -1);
    }
    for (const s of strays) stray(messages[s], s);
    i = j - 1;
  }
  if (!changed) return { messages, origin: messages.map((_, i) => i), rewritten: new Set() };
  return { messages: out, origin, rewritten };
}
