/**
 * A request the provider REFUSED AS INVALID — and, when it can be told, which block of the transcript
 * the refusal is about.
 *
 * **Why this is its own error.** Every other provider failure is about the moment: a throttle, an expired
 * credential, a dead connection. Retrying later can fix those, and loom already does (`retry.ts`). A
 * validation error is about the CONTENT, and the content is the transcript — which every later request
 * re-sends. So one refused block makes the whole conversation unrecoverable: the rescue message rides
 * behind it and is refused too (`~/.loom/library/fixing-loom-while-running-it`, measured). The only
 * way out is to take the block out, and only the adapter that built the request can say which block a
 * refusal names, because only it knows how the transcript was folded onto the wire (Converse drops the
 * system message and merges tool results; OpenAI keeps both).
 *
 * So an adapter throws this, and only for a status that means "your request is wrong" — see
 * `isInvalidStatus`. The agent (`worker/agent.ts`) quarantines the `culprit` and retries once. `message`
 * is the provider's own, unchanged, so the failure a person reads is word for word what it was.
 *
 * **A refusal that names NOTHING is still repaired when the request holds an attachment** (`fallback`,
 * measured 2026-11-29 on DeepSeek 4.1 Flash through SiliconFlow: `400 The declared image MIME type
 * (image/jpeg) does not match the actual image format (mpo)` — no `param`, no `messages[i].content[j]`,
 * and every later request refused the same way). See `allAttachments` for why every attachment in
 * the request is set aside at once, and the turn handed back.
 */

import type { ChatMessage } from "./types.ts";

/**
 * Where in the TRANSCRIPT (not on the wire) a refused thing came from. `index` is into the array handed
 * to `generate`. Exactly one of the refinements says what inside that message:
 *
 *     block        content[block] of an array-content message
 *     part         "text" / "reasoning" of an assistant message
 *     toolCallId   one of an assistant message's tool calls
 *     (none)       the message's whole content
 *
 * `andLater` is for the one refusal that is about a PREFIX rather than a block: a signed thinking block
 * bound to content that has moved (issue #3). Every later assistant turn's reasoning is stale for the same
 * reason, so they are repaired together, in one pass.
 */
export interface Culprit {
  index: number;
  block?: number;
  part?: "text" | "reasoning";
  toolCallId?: string;
  andLater?: boolean;
}

export class ProviderRejection extends Error {
  override name = "ProviderRejection";
  constructor(
    /** The provider's own words, unchanged — what a person saw before this class existed. */
    message: string,
    readonly provider: string,
    readonly status: number,
    /**
     * Where the refusal is repaired. The block the provider NAMED when it named one; otherwise — and only
     * for an attachment, see `allAttachments` — the one the adapter could not rule out. Undefined when
     * nothing may be touched: then the agent fails exactly as it did before this class existed.
     */
    readonly culprit: Culprit | undefined,
    options?: {
      cause?: unknown;
      /**
       * The refusal named NO block, and `culprits` is the set loom could not rule out rather than the
       * provider's own word — every attachment in the request. Carried so the notice can SAY so: a reader
       * told "the provider refused this picture" when the provider named nothing has been told a fact
       * nobody checked.
       */
      fallback?: { culprits: readonly Culprit[] };
    },
  ) {
    super(message, options);
    this.fallback = options?.fallback;
  }
  /**
   * Set when the culprit was CHOSEN (every attachment in the request), not named by the provider.
   * `culprits` is the whole set the repair takes out in one pass; `culprit` is the first, for a caller
   * that wants one.
   */
  readonly fallback?: { culprits: readonly Culprit[] };
}

/**
 * A REFUSAL THAT NAMES NOTHING, AND THE ATTACHMENTS IT IS ABOUT: every one of them, in ONE pass.
 *
 * A 400 that names no field and no path is still about the CONTENT, so leaving it alone leaves the
 * session unrecoverable — every later request re-sends the same history and is refused the same way, and
 * no instruction can ever succeed (measured 2026-11-29, SiliconFlow's `mime-mismatch` sentence, with a
 * real phone photo in the history). Something has to be taken out, and the only thing in a request that
 * an endpoint can object to as a FORMAT — a MIME type that does not match its bytes, a codec it cannot
 * decode, a picture past its decoder — is an attachment block.
 *
 * **ALL of them, not the oldest.** Picking one and retrying was the first design, and it guesses twice:
 * the refusal named nothing, so "the oldest is the culprit" is loom's guess, and a request holding two
 * attachments the endpoint will not take is refused again after the first goes (measured 2026-11-29: the
 * retry carried the second picture and the same sentence). The owner's rule is `加上错误信息然后让agent继续`
 * — add the error and let the agent continue — so the harness sets aside everything it cannot rule out,
 * says so, and hands the turn back. The agent decides on its next turn what to do with the placeholders:
 * convert the file, ask for another, or go on without it. The harness spends no second request guessing.
 *
 * None, and nothing is touched: a request of text alone that is refused for no stated reason is a refusal
 * no quarantine can repair, and deleting a message to fix it would be a guess with the conversation's own
 * words as the stake.
 */
export function allAttachments(attachments: readonly Culprit[]): Culprit[] {
  return [...attachments];
}

/**
 * Every attachment block in the array a provider was HANDED, oldest first, as the culprit that would
 * quarantine it — `{index, block}` only, because a block is the only thing this may ever take out.
 *
 * **THE INDEX MUST BE THE ONE `AgentWorker.#quarantine` WILL USE, and that is `messages`, not the
 * transcript.** The agent hands every adapter a COPY (`piiMask`, `worker/agent.ts`) and quarantines
 * `this.transcript[c.index]` — so an index into anything else names a different message, or none. That is
 * not hypothetical: with a registered private value the copy is a different ARRAY, and a culprit counted
 * from the wire quarantined the wrong message and left the picture in place, so the retry was refused
 * exactly as the first request was (measured 2026-11-29, the run this fallback was written for).
 *
 * Over the REQUEST and not over the wire, so a refusal that arrives mid-stream (where an adapter has no
 * request to map back) is repaired the same way. The two agree on which blocks are attachments: the
 * adapters only ever ADD or replace blocks (`capAttachments` keeps every index), never move one, and
 * `pairToolCalls` — the one thing that does re-index — is applied identically by all of them.
 */
export function attachmentCulprits(messages: readonly ChatMessage[]): Culprit[] {
  const out: Culprit[] = [];
  for (let i = 0; i < messages.length; i++) {
    const content = messages[i]?.content;
    if (!Array.isArray(content)) continue;
    for (let j = 0; j < content.length; j++) {
      const t = content[j]?.type;
      if (t === "image" || t === "document") out.push({ index: i, block: j });
    }
  }
  return out;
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
 * The line a PERSON reads after a repair — the TUI's notice lane, the page's, the handoff log — and the
 * one thing it is written against is that a person cannot act on any of the machinery.
 *
 * So: no route, no status code, no block type id, no `messages.N.content.M`, no archive path. One
 * sentence saying what was set aside and that the conversation is carrying on, because that is the whole
 * of what changed for them. The archive path is in the MODEL's notice (`quarantine.ts`'s placeholder and
 * `worker/agent.ts`'s `#quarantine`), where a reader can follow it; here it would only be noise under a
 * sentence that already says nothing was destroyed.
 *
 * `fallback` is said out loud when the provider named nothing: setting those aside is a choice loom made,
 * and a person whose pictures went missing is owed that word rather than a claim that the provider
 * picked them.
 */
export function repairNotice(
  what: string,
  fallback: { culprits: readonly Culprit[] } | undefined,
): string {
  // A FALLBACK IS ABOUT ATTACHMENTS BY CONSTRUCTION (`allAttachments` is handed `attachmentCulprits`), so
  // this word is the provider's own kind and not a guess. The thing `what` names is NOT: a signature
  // refusal sets aside the reasoning of earlier turns, and calling that an attachment is the sentence
  // issue #6 was filed for.
  const which = fallback
    ? ` (the provider named nothing, so all ${fallback.culprits.length} ` +
      `${fallback.culprits.length === 1 ? "attachment" : "attachments"} in it were set aside)`
    : "";
  return `[loom] the provider would not accept ${what}, so it was taken out of the conversation and ` +
    `a note left in its place${which} — nothing was lost, and the conversation is carrying on.`;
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

/**
 * A `messages.N` / `messages.N.content.M` path in a provider's message or `param`. Both spellings seen:
 * Converse writes `messages.4.content.1`, OpenAI's `param` writes `messages.[4].content.[1]`.
 */
export function wirePath(text: string): { message: number; block?: number } | undefined {
  const m = /messages\.?\[?(\d+)\]?(?:\.content\.?\[?(\d+)\]?)?/.exec(text);
  if (!m) return undefined;
  return { message: Number(m[1]), ...(m[2] !== undefined ? { block: Number(m[2]) } : {}) };
}

/**
 * A signed thinking block the provider says is bound to content that has MOVED — or undefined when the
 * refusal is about something else.
 *
 * **This refusal is about a PREFIX, not a block** (issue #3). Bedrock: "Invalid `signature` in `thinking`
 * block. The block is bound to a different conversation ... Content before this block differs from when it
 * was created, first at `messages.6.content.1`". The path names where the change was SEEN, which is the
 * turn's own text — repairing that takes out the answer and leaves the stale signature, so the next request
 * is refused identically. Measured in the issue's runs: 36-37 of 42 model calls were this same error and
 * the task never recovered.
 *
 * So the reasoning is what goes: the reasoning of every assistant turn from the one the path names — or
 * from the last assistant turn BEFORE it, since the path names where the change was first SEEN (the
 * message after the turn whose signature is stale) — and of every later one (`andLater`). One pass, in the
 * transcript, so every later request is clean rather than one block cleaner per call.
 *
 * `wireMessage` maps a wire index back to a transcript index, and `roles` says what each transcript message
 * is — the fold is not one-to-one (the system message leaves the list, a run of tool results merges), so
 * only the adapter can answer either.
 */
export function staleSignature(
  message: string,
  wireMessage: (i: number) => number | undefined,
  roles: readonly { role?: string }[],
): Culprit | undefined {
  if (!/`signature` in `thinking` block|bound to a different conversation/i.test(message)) {
    return undefined;
  }
  const path = wirePath(message);
  const seen = path ? wireMessage(path.message) ?? 0 : 0;
  // The path names where the change was first SEEN — the message AFTER the turn whose signature is stale
  // (measured: `messages.3.content.1` for the assistant turn at transcript 2) — so the walk starts one
  // message EARLIER and takes the last assistant turn at or before it.
  let at = Math.max(0, seen - 1);
  while (at > 0 && roles[at]?.role !== "assistant") at--;
  return { index: at, part: "reasoning", andLater: true };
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
