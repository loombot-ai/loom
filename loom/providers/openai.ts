// OpenAI-compatible provider: anything speaking that wire format — a local vLLM, Qwen, GLM, or
// `api.openai.com` itself. The endpoint is always given (`openai:MODEL@URL`); nothing here is
// defaulted, see the constructor.
//
// The official client, not a hand-rolled POST. The hand-rolled version was 75 lines and worked for the
// one shape it covered, which is exactly why it was the wrong thing to keep: the wire format is not the
// hard part. What the client owns that those 75 lines never would is **streaming** — SSE framing plus
// accumulating `tool_calls` across deltas, where each fragment carries a partial JSON string that has
// to be concatenated per index before it can be parsed. That is a genuine wheel, and loom will want it.
//
// `maxRetries` is loom's number (`retry.ts`), for loom's measured reasons.
//
// STREAMED since 2026-09-25 (`stream: true`), for stall detection: the answer is assembled here into
// exactly the completion a non-streamed call returns (`assembleCompletion`), so `AgentWorker` still
// receives one `AssistantTurn` and only the stall watchdog sees the deltas (`GenerateOptions.onEvent`).
import OpenAI from "openai";
import { OPENAI_LIMITS } from "./attachment_limits.ts";
import type {
  AssistantTurn,
  ChatMessage,
  GenerateOptions,
  Provider,
  UnparsedArguments,
} from "./types.ts";
import {
  ATTEMPTS,
  MidStreamError,
  OPENAI_RETRIES,
  ReasoningOnlyTurn,
  StreamTruncatedError,
  withMidStreamRetry,
} from "./retry.ts";
import { metaLine, withMetaLine } from "./tool_meta.ts";
import {
  allAttachments,
  attachmentCulprits,
  ContentRefusal,
  type Culprit,
  isInvalidStatus,
  pairToolCalls,
  ProviderRejection,
  wirePath,
} from "./rejection.ts";

// deno-lint-ignore no-explicit-any -- the OpenAI message union is large; `toMessages` builds it.
type Wire = Record<string, any>;

/**
 * loom's transcript -> OpenAI chat/completions messages. The counterpart of `toConverse`.
 *
 * It used to be `messages as never`: the transcript went out exactly as `AgentWorker` built it, which is
 * ALMOST right and silently wrong. **Two differences are real**, and each is a 400 from a live
 * endpoint that no scripted test could show — which is why they went unnoticed for so long:
 *
 *  - **A message's content is not always a string.** An exec's output, a handoff and every tool
 *    result arrive as `ContentBlock[]` (`worker/agent.ts` `render` and `#dispatch`), and loom's image
 *    block is `{type:"image", media_type, data}` — not OpenAI's `{type:"image_url", image_url:{url}}`.
 *    Sent raw, the content array is rejected outright. This one is PROVEN: the shapes differ, so a
 *    translation must exist, and a live vLLM consumed the translated form.
 *
 *  - **A document block has NO part on this wire.** `{type:"file", …}` is not a shape a compatible
 *    endpoint takes, and its refusal names no field at all (`documentNote` below): the block then
 *    rides in the history and every later request is refused. It goes as a STATEMENT in the text, so
 *    the attachment is visibly unavailable rather than fatal — measured live 2026-10-03/05.
 *
 * **Two further choices here were folklore and are now MEASURED — and the measurement says to keep
 * them.** Both pick between shapes `openai@6.49.0`'s own declarations permit either way:
 *
 *  - a text-only message goes as a plain STRING rather than a one-element parts array
 *    (`content: string | Array<ChatCompletionContentPart>` — both legal);
 *  - an assistant turn that only called tools sends `content: null` rather than `""`
 *    (`content?: string | Array<…> | null` — both legal).
 *
 * The old note said the terser form was "believed safer on small servers", unmeasured. Measured
 * 2026-09-14 against vLLM serving Qwen3.8-27B's real chat template
 * (`tests/live/openai.ts`): **both alternatives are accepted, 200 each.** So the terser forms are
 * not load-bearing there — which makes this a free choice rather than a constraint, and two things
 * break the tie toward what is already here. A plain string is the CANONICAL form, so it is the one
 * every OpenAI-compatible server has to handle, while the parts array is the one only some do; and it
 * is smaller, by a fixed ~17 bytes on every user and tool message (+9% on a 40-turn transcript of
 * short messages, negligible once payloads are large). Neither reason is dramatic, which is the point:
 * with correctness equal on the server we can actually test, prefer the shape with the wider blast
 * radius of support.
 *
 * The `tool` role was measured separately, because it is a different declared type
 * (`string | ChatCompletionContentPartText[]`, text parts only) and it is the branch that carries an
 * image back from a tool: a parts array there is accepted AND the value reaches the model — the reply
 * quoted the tool result, which a 200 alone would not have shown.
 *
 * **One thing remains unmeasured, so do not overclaim: `api.openai.com` itself.** No key was to hand,
 * and it is deprioritised rather than forgotten — the shapes we send are the canonical ones, which is
 * the case that endpoint is least likely to refuse. `LOOM_LIVE_OPENAI=gpt-4o-mini@https://api.openai.com/v1`
 * plus a key settles it in one run.
 *
 * **Five "adaptations" were deleted from here, all by one rule: an adaptation must name the shape that
 * forced it, and that shape must have been OBSERVED.** Each looked like robustness and was dead weight.
 * Recorded so they are not helpfully reintroduced:
 *
 *  - `c.function?.name ?? c.name`, `?? c.arguments ?? {}`, `JSON.stringify` on the arguments, and
 *    re-adding `type: "function"` — four tolerances for tool-call shapes **nothing produces**. There is
 *    exactly one place a tool call is built (`agent.ts`) and it already emits
 *    `{id, type: "function", function: {name, arguments: JSON.stringify(…)}}`; `sessions.ts` round-trips
 *    the transcript through JSON, so a string stays a string. `tool_calls` now passes through untouched
 *    and `tests/openai_shape_test.ts` pins that coupling to `agent.ts` in both directions.
 *  - **relocating an image out of a `tool` message** into a following user turn, because
 *    `api.openai.com` takes only text parts there
 *    (`ChatCompletionToolMessageParam.content: string | ChatCompletionContentPartText[]`). Both paths
 *    loom runs take the image natively — measured on vLLM, and true by construction on Bedrock
 *    (`ToolResultContentBlock` has an `ImageMember`) — while the OpenAI restriction was read off a type
 *    declaration and never exercised live. What settled it: without the branch, that case is a **400
 *    naming the field**, which is loud. The silent failure would be DROPPING the image; being told no is
 *    the good kind of wrong. (The Responses API lifts the restriction, so the fix there is that
 *    endpoint, not a reshuffle here.)
 */
export function toMessages(
  transcript: ChatMessage[],
  /** Filled with where each wire message and part came from — see `toConverse`'s, the same idea. */
  origins?: WeakMap<object, Culprit>,
): Wire[] {
  const out: Wire[] = [];
  // Paired first: OpenAI refuses an unanswered call exactly as Converse does (`rejection.ts`).
  const paired = pairToolCalls(transcript);
  const messages = paired.messages;
  const note = (o: object, c: Culprit | undefined) => {
    if (origins && c && c.index >= 0) origins.set(o, c);
  };
  /** The message being translated, so `parts` can say which transcript block a part came from. */
  let at = -1;
  let whole = true;

  /** An image block as a data URI, which is what every OpenAI-compatible VL endpoint accepts. */
  const imageUrl = (b: Wire) => ({
    type: "image_url",
    image_url: { url: `data:${b.media_type};base64,${b.data}` },
  });

  /**
   * A DOCUMENT on this wire: a STATEMENT the model reads, never a `file` part. **This is the disposition
   * of a block this wire cannot carry, and the reason it is a DROP rather than a downgrade to text.**
   *
   * The `file` part was measured against a real endpoint, and it is not a warning — it is the end of the
   * conversation. SiliconFlow (an `openai` entry aimed at its own endpoint, 2026-10-03) answers a request
   * carrying one with `{"code":20029,"message":"Only text and image_url are supported."}` — no `param`
   * and no path, so the block is not even locatable — and, because the block rides in the transcript,
   * EVERY later request is refused the same way, the message asking for the fix included.
   *
   * NOT a downgrade to text: `data` is base64 of a PDF, an archive or an Office file — bytes no language
   * model reads as characters — so "degrading" it would spend the context on a wall of base64 on every
   * turn and say nothing. The honest option is to drop it and say so, which is also what the Anthropic
   * adapter already does for the Office formats Messages cannot read (`anthropic.ts` `documentBlock`).
   *
   * Nothing is DESTROYED: the block stays in the transcript and in the session file, and only the
   * REQUEST gets the note — the same bargain `capAttachments` makes for an attachment over the cap.
   * This is the SECOND line of defence behind the writer: `imageBlock` makes no document block for a
   * text file at all now, so what reaches here is a block from an older loom's session file or a format
   * (`pdf`, `docx`, …) this wire has no part for. Both must not 400.
   *
   * That a `file` part is never sent is a deliberate LOSS: `api.openai.com` itself does take one (its
   * documented file inputs, which is where `OPENAI_LIMITS.document.bytes` came from). Nothing here
   * measures that endpoint; every compatible server that WAS measured refuses it, so the shape that is
   * safe everywhere wins. A provider measured to take documents wants a capability flag here, not a guess.
   */
  const documentNote = (b: Wire): string =>
    `[loom] the ${b.format ?? "document"} attachment "${b.name ?? "document"}" was not sent: ` +
    `this endpoint carries text and images only. Nothing was lost — a document block does not travel ` +
    `on this wire, and it is still in this conversation's history.`;

  const parts = (content: unknown): { text: string; images: Wire[] } => {
    if (typeof content === "string") return { text: content, images: [] };
    const blocks = (content as Wire[]) ?? [];
    // Each part remembers its transcript block. The text parts are JOINED into one, so a refusal
    // naming the text can only be traced to the message, not to one of its blocks.
    const traced = (type: string, make: (b: Wire) => Wire) =>
      blocks.flatMap((b, j) => {
        if (b.type !== type || !b.data) return [];
        const part = make(b);
        note(part, whole ? { index: at } : { index: at, block: j });
        return [part];
      });
    // A document becomes a NOTE that rides in the text (`documentNote`): this wire has no part for it,
    // and a statement about the message's content is text. Appended AFTER the message's own words, so
    // no value has anything spliced into the middle of it.
    const own = blocks.filter((b) => b.type === "text").map((b) => b.text ?? "").join("");
    const notes = blocks.filter((b) => b.type === "document").map(documentNote);
    return {
      // `.filter` rather than a plain join: a message with only a document and no words of its own gets
      // the note alone, with no blank line above it (the `withMetaLine` rule).
      text: [own, ...notes].filter((s) => s !== "").join("\n"),
      images: traced("image", imageUrl),
    };
  };

  /**
   * Parts ONLY when there is an image to carry; text alone goes as a plain string. One home for that
   * rule, because `user` and `tool` both need it and had a copy each — see the header for why the
   * string form is the one we send when either would work.
   */
  const content = (c: unknown, meta?: unknown): string | Wire[] => {
    const { text, images } = parts(c);
    // A tool result's METADATA (`./tool_meta.ts`): the final line of the string, or the final text part
    // after the value's parts. Never joined INTO the value's own text part — that part is the value.
    if (!images.length) return withMetaLine(text, meta);
    const line = metaLine(meta);
    // An image-only message (a paste with no words) has no text part at all: an empty one says nothing,
    // and a strict server refuses a blank text part.
    return [
      ...(text ? [{ type: "text", text }] : []),
      ...images,
      ...(line ? [{ type: "text", text: line }] : []),
    ];
  };

  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    at = paired.origin[i];
    whole = paired.rewritten.has(i) || typeof m.content === "string";
    if (m.role === "system") {
      // NO origin: the system prompt is rebuilt by loom on every run, and quarantining it would
      // take away the model's instructions to fix a refusal that cannot be about them.
      out.push({ role: "system", content: m.content });
      continue;
    }
    if (m.role === "assistant") {
      pushed({
        role: "assistant",
        // `null` rather than `""` for a tool-only turn. Both are legal per OpenAI's own types and
        // vLLM takes either (measured); `null` is the canonical one. See the header.
        content: m.content || null,
        // Back to the server, because the chat template consumes it — see `AssistantTurn.reasoning`.
        // `reasoning_content` is the OUTGOING name whichever spelling came back, because that is what
        // the template reads (`message.reasoning_content`); the response field name is the server's
        // choice and does not have to match.
        ...(m.reasoning?.text ? { reasoning_content: m.reasoning.text } : {}),
        // Untouched — `agent.ts` already builds OpenAI's exact shape. See the header.
        ...(m.tool_calls?.length ? { tool_calls: m.tool_calls } : {}),
      });
      continue;
    }
    if (m.role === "tool") {
      pushed({ role: "tool", tool_call_id: m.tool_call_id, content: content(m.content, m.meta) });
      continue;
    }
    pushed({ role: "user", content: content(m.content) });
  }
  return out;

  function pushed(w: Wire) {
    note(w, { index: at });
    out.push(w);
  }
}

/**
 * **The endpoint is a required ARGUMENT, with no default and no env-var fallback.** A model name says
 * nothing about where it is served, so no default is right more often than it is wrong: defaulting to
 * OpenAI makes the commonest mistake silent in the worst way — `openai:qwen38` reaches OpenAI, which
 * answers about an unknown model or a bad key, so you debug credentials instead of noticing you never
 * said where your server was. `localhost:8000` is no better, a guess about someone else's deployment.
 *
 * It came from `LOOM_OPENAI_BASE_URL` until the spec learned to carry it. An endpoint is not a secret,
 * so nothing forced it out of argv, and the variable's real cost was that it could disagree with the
 * spec beside it — one run pointed somewhere nobody named because a shell still exported it. The KEY
 * stays in the environment for the opposite reason: it IS a secret, and argv is world-readable via `ps`.
 *
 * The check throws at CONSTRUCTION, not on the first turn: `factory.ts` builds the provider before the
 * run starts, so a caller passing nothing fails while the message is still the only thing on screen.
 * `factory.ts` refuses a spec with no `@` before reaching here, so this guard is for a programmatic
 * caller.
 *
 * `apiKey` is optional to YOU but not to the client: `new OpenAI({apiKey: ""})` **throws**
 * `Missing credentials. Please pass an apiKey…`, which a test caught — so an unset
 * `OPENAI_API_KEY` made a local vLLM unreachable, with an error about credentials for a server
 * that wants none. Unset therefore becomes a PLACEHOLDER rather than an empty string. It is sent as a
 * `Bearer` header and ignored by any server not checking one; a server that IS checking rejects it,
 * which is the correct outcome and names the right problem.
 */
/**
 * Where `factory.ts` reads the OpenAI-compatible key from: optional, since a local vLLM needs none.
 *
 * IT WAS `LOOM_OPENAI_API_KEY` UNTIL 2026-10-05, so a key meant for another tool could not be sent to an
 * endpoint that did not ask for it; it is `OPENAI_API_KEY` now - the name the zero-config path already
 * reads - because the person names the endpoint in the same form the key goes with.
 */
export const OPENAI_KEY_VAR = "OPENAI_API_KEY";

/** Sent when no key is configured, because the client refuses to be built without one. */
const NO_KEY = "no-key-configured";

export class OpenAIProvider implements Provider {
  /** OpenAI's documented 20 MB per image; no side limit, it resizes (`./attachment_limits.ts`). */
  readonly attachmentLimits = OPENAI_LIMITS;

  #client: OpenAI;
  /** Requests a stream that keeps failing MID-ANSWER gets, in all — the SDK's budget (`withMidStreamRetry`). */
  #midStreamTries: number;

  constructor(
    private model: string,
    baseUrl: string,
    /** The key, or undefined for none (a placeholder is sent). READ FROM THE ENVIRONMENT IN `factory.ts`
     * ONLY (`OPENAI_KEY_VAR`), as the Anthropic key is: a provider is given its key, never looks for it. */
    apiKey: string | undefined,
    private temperature = 0.7,
    /** A test seam: `attempts`, the SDK's retry count. */
    opts: { attempts?: number } = {},
  ) {
    if (!baseUrl?.trim()) {
      throw new Error(
        "openai: no endpoint. Give one as openai:MODEL@URL — e.g. " +
          "openai:qwen38@http://localhost:8000/v1 for vLLM, or " +
          "openai:gpt-4o-mini@https://api.openai.com/v1 for OpenAI. " +
          "There is no default: a model name does not say where it is served.",
      );
    }
    this.#midStreamTries = Math.max(1, opts.attempts ?? ATTEMPTS);
    this.#client = new OpenAI({
      apiKey: apiKey || NO_KEY,
      baseURL: baseUrl.replace(/\/+$/, ""),
      // The earlier ladder's count, not `ATTEMPTS`: this SDK's retries are invisible to the watchdog
      // (`OPENAI_RETRIES`).
      maxRetries: opts.attempts ?? OPENAI_RETRIES,
      // NO `timeout`. It was `OPENAI_STALL_MS` (600 s, a judgement) while the call was not streamed and
      // this was the only clock on it. The client's `timeout` ends at the response HEADERS (it is
      // cleared in `fetchWithTimeout`'s `finally`, openai 6.49.0), so on a stream it never saw the body
      // at all; the stall watchdog (`FIRST_EVENT_MS`, `SILENCE_MS`) sees every event, and fires long
      // before the client's own 10-minute default could.
    });
  }

  async generate(
    messages: ChatMessage[],
    tools: unknown[],
    opts: GenerateOptions = {},
  ): Promise<AssistantTurn> {
    const origins = new WeakMap<object, Culprit>();
    const wire = toMessages(messages, origins);
    // The wire report, when a caller asked for one: a fetch that says so as the request leaves. A
    // per-call client (`withOptions` is a shallow copy) rather than a shared hook, so two concurrent
    // calls on one provider cannot report each other.
    const onWire = opts.onWire;
    // ALWAYS a per-call client, so the error-body report below cannot be forgotten when nobody asked for
    // a wire report. It is a shallow copy, so two concurrent calls cannot report each other.
    const client = this.#client.withOptions({
      fetch: async (input: string | URL | Request, init?: RequestInit) => {
        onWire?.();
        return await withReadableError(await fetch(input, init));
      },
    });
    // ONE request; `withMidStreamRetry` below sends it again when the stream fails MID-ANSWER in a way
    // the next request can fix (`midStreamTransient`).
    const once = () => {
      let streaming = false;
      return client.chat.completions.create({
        model: this.model,
        // STREAMED, and usage asked for: without `include_usage` a stream carries no token counts at all,
        // and the agent-count card reads them.
        stream: true,
        stream_options: { include_usage: true },
        messages: wire as never,
        temperature: this.temperature,
        // `tools` is OMITTED, not `[]`, when there is nothing to send — the compaction summariser calls
        // `generate` with an empty list. Omitting an optional key is the spec-clean form, so this one
        // needs no folklore to justify it. `tool_choice: "auto"` is OpenAI's own default when tools are
        // present, so it is redundant there and kept only because a compatible server's default may not
        // match — cheap insurance, not a measured requirement.
        ...(tools?.length
          ? {
            tools: tools.map((t) => ({ type: "function" as const, function: t as never })),
            tool_choice: "auto" as const,
          }
          : {}),
      }, { signal: opts.signal }).then(
        // The same catch covers both places a refusal can arrive: the HTTP 400 at stream start, and an
        // `error` the server sends mid-stream, which the client throws from the iterator.
        async (stream) => {
          // From here on a failure is MID-STREAM: the client's own retries ended with the headers.
          streaming = true;
          const assembled = await assembleCompletion(stream, opts.onEvent);
          // AN ABORTED STREAM ENDS QUIETLY: the client's iterator swallows its own `AbortError` and just
          // stops (openai 6.49.0, `Stream`), so without this an Esc mid-answer came back as a SUCCESSFUL
          // turn carrying half a sentence — found by the Esc test.
          opts.signal?.throwIfAborted();
          return assembled;
        },
      ).catch((e) => {
        // An interrupt is an interrupt, whatever the stream was doing when it landed.
        if (opts.signal?.aborted) throw opts.signal.reason ?? e;
        // The CONTENT refused (Azure OpenAI's prompt filter: a 400 with `error.code: content_filter`) is
        // not an invalid request — no block can be taken out to fix it — so it is checked first.
        if (e instanceof OpenAI.APIError && e.code === "content_filter") {
          throw new ContentRefusal("openai", "error.code: content_filter", e.message);
        }
        // A refusal of the REQUEST leaves as a `ProviderRejection` — at stream start or mid-stream.
        const rejected = openAIRejection(e, wire, origins, messages);
        if (rejected) throw rejected;
        if (streaming && midStreamTransient(e)) throw new MidStreamError("openai", e);
        throw e;
      });
    };
    const res = await withMidStreamRetry(once, {
      label: "openai",
      signal: opts.signal,
      tries: this.#midStreamTries,
      onRestart: opts.onRestart,
    });
    return parseCompletion(res);
  }
}

/**
 * A tool call whose `arguments` did not parse AND cannot be ANSWERED — so the run stops here, saying why.
 *
 * The answer is the normal path (`UnparsedArguments`, and `#dispatch` in `worker/agent.ts`): the model is
 * told what arrived and asked for the call again in smaller pieces. This is the one case with nothing to
 * tell it — a call with no `id` can be given no `tool_call_id`, so no tool result can be paired with it,
 * and a transcript holding a call and no result is refused by the very next request (`rejection.ts`
 * `NO_RESULT`). Stopping is then correct; stopping on `Unterminated string in JSON at position 3147` and
 * nothing else is not, which is why the message carries every fact a person needs: the provider, the tool,
 * the characters that arrived, the parser's own words, and `finish_reason`.
 */
export class TruncatedToolCallError extends Error {
  override name = "TruncatedToolCallError";
  constructor(
    readonly provider: string,
    readonly tool: string,
    readonly unparsed: UnparsedArguments,
  ) {
    super(
      `${provider}: the tool call ${tool ? `\`${tool}\`` : "(no name)"} could not be answered. ` +
        `Its \`arguments\` string (${unparsed.raw.length} characters) did not parse — ${unparsed.error} ` +
        `— and the call carries no id, so no tool result can be paired with it` +
        (unparsed.finishReason ? `; finish_reason: ${unparsed.finishReason}` : "") + ".",
    );
  }
}

/**
 * The model's `arguments` STRING as the object the agent runs, or the reason it is not one.
 *
 * A BARE `JSON.parse` here was a crash and not a parse. An OpenAI-compatible endpoint assembles this
 * string from streamed fragments that the MODEL wrote, so a long call that reaches the output limit — or a
 * stream that dies mid-argument — arrives as JSON that stops mid-token, and the throw left the adapter,
 * where `retry.ts` treats a provider error as FATAL by design. Measured 2026-10-11: `Unterminated string in
 * JSON at position 3147`, and a worker parked on it (card t20261011-025145-e0e0).
 *
 * `{}` is deliberately NOT the fallback, though it is right where the other two adapters use it:
 * `anthropic.ts` `toAnthropic` and `bedrock.ts` `toConverse` are the REPLAY fold, where a request is being
 * rebuilt and nothing can execute, while THIS value is what the agent dispatches. `repl_list` and `wait`
 * take no required argument, so a `{}` here is a VALID call that really runs — with arguments nobody sent.
 * The call is marked instead, and answered with a tool result that says so.
 */
function argumentsOf(
  raw: string,
  finishReason?: string,
): { arguments: Record<string, unknown>; unparsed?: UnparsedArguments } {
  // A call with NO arguments is legal and arrives as `"{}"` (or `""`, which some servers send), so only a
  // string with something in it can be a truncation.
  if (!raw.trim()) return { arguments: {} };
  try {
    return { arguments: JSON.parse(raw) as Record<string, unknown> };
  } catch (e) {
    return {
      arguments: {},
      unparsed: {
        raw,
        error: e instanceof Error ? e.message : String(e),
        ...(finishReason ? { finishReason } : {}),
      },
    };
  }
}

/**
 * A chat completion — non-streamed, or assembled by `assembleCompletion` — as an `AssistantTurn`. The ONE
 * parser for both, so the turn cannot differ by transport.
 */
// deno-lint-ignore no-explicit-any -- a decoded JSON body; the fields read are named below.
export function parseCompletion(res: Record<string, any>): AssistantTurn {
  const msg = res.choices[0].message as OpenAI.ChatCompletionMessage & {
    // Two spellings, and BOTH are observed — this is not defensive tolerance for a shape nobody
    // produces. vLLM 0.29.0 returns `reasoning` (measured against a live server, message keys
    // `[annotations, audio, content, function_call, reasoning, refusal, role]`), while older builds
    // and SGLang return `reasoning_content`, which is also the name Qwen3.8's chat template reads
    // on the way back IN. Neither is in the openai package's declared type.
    //
    // Present only when the server was started with `--reasoning-parser`. Without that flag the
    // thinking arrives inside `content` instead, tags and all, and there is nothing here to split.
    reasoning_content?: string | null;
    reasoning?: string | null;
  };
  // Read FIRST: `finish_reason` is what tells a call cut off at the output limit from one the model
  // simply wrote wrong, and the refusal checks below read it too.
  const finish = res.choices[0].finish_reason;
  const calls = (msg.tool_calls ?? []).map((tc) => {
    const fn = (tc as { function?: { name: string; arguments?: string } }).function;
    const name = fn?.name ?? "";
    // THE ONE PLACE a provider's arguments are parsed out of TEXT, so the one place a TRUNCATED call can
    // arrive. Marked rather than thrown, and never `{}`-ed into a runnable call (`argumentsOf`).
    const { arguments: args, unparsed } = argumentsOf(fn?.arguments ?? "", finish);
    // An unanswerable one is the exception, and it has to stop the run rather than take the conversation
    // with it — see `TruncatedToolCallError`.
    if (unparsed && !(typeof tc.id === "string" && tc.id)) {
      throw new TruncatedToolCallError("openai", name, unparsed);
    }
    return { id: tc.id, name, arguments: args, ...(unparsed ? { unparsed } : {}) };
  });
  // A REFUSAL, whatever the content: `content_filter` means "content was omitted due to a flag from our
  // content filters" (the client's own `finish_reason` doc), so what did arrive is not the answer. And
  // a message whose `refusal` is set with nothing else in it is the model declining — vLLM sends the key
  // as null on every message (measured), so only a non-empty string counts.
  if (finish === "content_filter") {
    throw new ContentRefusal("openai", "finish_reason: content_filter");
  }
  const refusal = (msg as { refusal?: unknown }).refusal;
  if (typeof refusal === "string" && refusal && !msg.content && !calls.length) {
    throw new ContentRefusal("openai", "message.refusal", refusal.slice(0, 300));
  }
  const u = res.usage;
  // AN EMPTY TURN IS AN ERROR, as in `bedrock.ts` `parseTurn` and `anthropic.ts` `parseMessage`: a stop
  // with no text and no tool call is the one outcome the agent cannot tell from a model that chose to say
  // nothing, and it used to be stored as an empty reply. After the refusal checks above, so a
  // `content_filter` stays a `ContentRefusal`. Reasoning alone does not make a turn — nothing in it can be
  // acted on — so it is named, as Bedrock names it: the tokens were spent, just not on an answer.
  const reasoned = msg.reasoning_content ?? msg.reasoning;
  const usage = {
    // `input` is the UNCACHED part, the meaning it has for Anthropic and Bedrock, because
    // `agent.ts` rebuilds the context as `input + cacheRead + cacheWrite`. OpenAI-style
    // `prompt_tokens` INCLUDES the cached tokens (measured against SiliconFlow, 2026-09-29:
    // `prompt_tokens` 3746 with `cached_tokens` 3072 for one 3746-token prompt), so passing it
    // through counted every cached token twice: context read ~2x the real size, compaction fired
    // early, and the cost view billed the cached share at the full price as well.
    input: Math.max(0, (u?.prompt_tokens ?? 0) - (u?.prompt_tokens_details?.cached_tokens ?? 0)),
    output: u?.completion_tokens ?? 0,
    ...(u?.prompt_tokens_details?.cached_tokens
      ? { cacheRead: u.prompt_tokens_details.cached_tokens }
      : {}),
  };
  if (!msg.content && !calls.length) {
    const message =
      `openai returned an empty turn (finish_reason: ${
        finish ?? "unknown"
      }) — no text and no tool call` +
      (reasoned ? `, only reasoning (${u?.completion_tokens ?? "?"} output tokens)` : "") +
      (finish === "length" ? "; the server's output-token limit was reached" : "");
    // The reasoning ran into the limit: a second draw can answer (`ReasoningOnlyTurn`, retried by the
    if (reasoned && finish === "length") {
      throw new ReasoningOnlyTurn(message, usage);
    }
    throw new Error(message);
  }
  return {
    text: msg.content ?? "",
    toolCalls: calls,
    ...((msg.reasoning_content ?? msg.reasoning)
      ? { reasoning: { text: (msg.reasoning_content ?? msg.reasoning)! } }
      : {}),
    usage,
  };
}

/**
 * A `stream: true` chunk sequence, assembled into the body a non-streamed call returns:
 * `{choices: [{message, finish_reason}], usage}`, handed to `parseCompletion`.
 *
 * `onEvent` is called for EVERY chunk — the stall watchdog's heartbeat. The rules, each the
 * non-streamed field it reproduces:
 * - `content` deltas concatenate; a stream with none (or only empty ones) leaves `content: null`, as the
 *   non-streamed call does for a tool-only answer;
 * - reasoning deltas concatenate under WHICHEVER name the server used, `reasoning_content` or `reasoning`
 *   (both observed, see `parseCompletion`), so the spelling survives the transport;
 * - `tool_calls` deltas are keyed by `index`: the first fragment carries `id` and `function.name`, and
 *   `function.arguments` is a JSON string concatenated across fragments — parsed by `parseCompletion`,
 *   exactly as the non-streamed string is;
 * - `finish_reason` is the last one seen, and `usage` arrives in a final chunk with `choices: []`.
 */
export async function assembleCompletion(
  // deno-lint-ignore no-explicit-any -- the client's chunk type does not declare the reasoning fields.
  stream: AsyncIterable<Record<string, any>>,
  onEvent?: () => void,
): Promise<Record<string, unknown>> {
  let content: string | null = null;
  let refusal: string | null = null;
  const reasoning: Record<string, string> = {};
  const calls = new Map<
    number,
    { id: string; type: string; function: { name: string; arguments: string } }
  >();
  let finish: string | null = null;
  let usage: unknown;
  let role = "assistant";
  let chunks = 0;
  for await (const chunk of stream) {
    chunks++;
    onEvent?.();
    if (chunk.usage) usage = chunk.usage;
    const choice = chunk.choices?.[0];
    if (!choice) continue;
    if (choice.finish_reason) finish = choice.finish_reason;
    const d = choice.delta ?? {};
    if (d.role) role = d.role;
    // An EMPTY delta is not content: servers open with `{role, content: ""}` even for a tool-only answer,
    // whose non-streamed body says `content: null`.
    if (typeof d.content === "string" && d.content) content = (content ?? "") + d.content;
    if (typeof d.refusal === "string" && d.refusal) refusal = (refusal ?? "") + d.refusal;
    for (const k of ["reasoning_content", "reasoning"]) {
      if (typeof d[k] === "string") reasoning[k] = (reasoning[k] ?? "") + d[k];
    }
    for (const tc of d.tool_calls ?? []) {
      const i = tc.index ?? 0;
      let c = calls.get(i);
      if (!c) calls.set(i, c = { id: "", type: "function", function: { name: "", arguments: "" } });
      if (tc.id) c.id = tc.id;
      if (tc.type) c.type = tc.type;
      if (tc.function?.name) c.function.name += tc.function.name;
      if (tc.function?.arguments) c.function.arguments += tc.function.arguments;
    }
  }
  // A server that IGNORES `stream: true` and answers with one JSON body yields no chunks at all through the
  // client — found when three test fakes that still answered JSON produced empty turns, silently. An empty
  // turn is the one outcome the agent cannot tell from a model that said nothing, so it is an error here.
  if (chunks === 0) {
    throw new Error(
      "openai: the endpoint answered a streaming request (stream: true) with no stream events — " +
        "it may not support streaming, or the connection closed before the first event",
    );
  }
  // No finish_reason, no answer: a stream that stopped early (the server closed it) is a dropped
  // connection, not a short reply. Every server this has met sends one on its last choice chunk.
  if (finish === null) throw new StreamTruncatedError("openai");
  const toolCalls = [...calls.entries()].sort(([a], [b]) => a - b).map(([, c]) => c);
  return {
    choices: [{
      index: 0,
      message: {
        role,
        content,
        ...(refusal ? { refusal } : {}),
        ...reasoning,
        ...(toolCalls.length ? { tool_calls: toolCalls } : {}),
      },
      finish_reason: finish,
    }],
    ...(usage ? { usage } : {}),
  };
}

/**
 * A NON-OK response, made one the client can describe — or the same one, untouched, when it already is.
 *
 * The client's message comes from the body's `error.message` and NOTHING else (openai 6.49.0,
 * `core/error.mjs` `APIError.makeMessage`: `error?.message ?? error ? JSON.stringify(error) : message`,
 * where `message` is the raw text ONLY when the body is not JSON at all — `client.mjs` sets
 * `errMessage = errJSON ? undefined : errText`). So a JSON error body in any other shape loses its text
 * twice over: there is no `error` key to read, and the text that could have stood in for it was dropped
 * for being JSON. Measured against SiliconFlow, whose 402 is
 * `{"code":30001,"message":"Sorry, your account balance is insufficient","data":null}` — and loom said
 * `provider error: 402 status code (no body)`, which names neither the vendor nor the reason.
 *
 * So the body is re-wrapped as `{"error": <the body>}`, which is the one shape the client reads: the
 * message becomes `402 Sorry, your account balance is insufficient`, and whatever the vendor put in
 * `code`/`type`/`param` survives onto the `APIError` for the classification that already exists
 * (`openAIRejection`, `midStreamStatus`). Wrapped ONLY when there is no `error` key of its own and some
 * field really does carry a sentence — OpenAI's own envelope, and every verbatim copy of it, is left
 * exactly as it was, which is what keeps this from shadowing a shape that already worked.
 *
 * The body is read from a CLONE, so the client still gets the response it would have got; and only on a
 * non-OK status, so the streaming path pays nothing. A body that is not JSON is left alone: there the
 * client already prints the text itself.
 */
export async function withReadableError(res: Response): Promise<Response> {
  if (res.ok) return res;
  let text: string;
  try {
    text = await res.clone().text();
  } catch {
    return res; // an unreadable body is the client's own report to make
  }
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return res;
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) return res;
  const o = body as Record<string, unknown>;
  if (o.error) return res;
  const said = [o.message, o.msg, o.detail, o.error_msg, o.reason].find(
    (v) => typeof v === "string" && v.trim(),
  );
  if (typeof said !== "string") return res;
  // The re-encoded body is JSON now whatever it was on the wire, so the length and encoding headers of
  // the original no longer describe it.
  const headers = new Headers(res.headers);
  headers.delete("content-length");
  headers.delete("content-encoding");
  return new Response(JSON.stringify({ error: o }), {
    status: res.status,
    statusText: res.statusText,
    headers,
  });
}

/**
 * The HTTP status an error EVENT stands for, when it arrived mid-stream and so has none of its own.
 *
 * Measured through the real client (openai 6.49.0), from SSE the local fake sends: an `event: error`
 * frame or a `data: {"error": ...}` chunk is thrown from the iterator as an `APIError` with `status`
 * UNDEFINED, carrying the body's `error.code` (a number or a numeric string — vLLM and OpenAI differ)
 * and `error.type`. The code is read first; failing that the type, in OpenAI's documented names.
 */
function midStreamStatus(e: InstanceType<typeof OpenAI.APIError>): number | undefined {
  // deno-lint-ignore no-explicit-any
  const err = e as any;
  const code = Number(err.code ?? err.error?.code);
  if (Number.isInteger(code) && code >= 100 && code < 600) return code;
  const type = String(err.type ?? err.error?.type ?? "");
  if (/invalid_request/.test(type)) return 400;
  if (/rate_limit/.test(type)) return 429;
  if (/server_error|overloaded|unavailable|timeout/.test(type)) return 503;
  return undefined;
}

/**
 * Is this mid-stream failure one a NEW request can fix? An error event standing for 408/429/5xx
 * (`midStreamStatus`), a stream that ended with no `finish_reason`, or a dropped socket — which the
 * client surfaces as a bare `TypeError` ("error reading a body from connection", measured) or its own
 * `APIConnectionError`.
 */
export function midStreamTransient(e: unknown): boolean {
  if (e instanceof StreamTruncatedError) return true;
  if (e instanceof OpenAI.APIConnectionError) return true;
  if (e instanceof OpenAI.APIError) {
    if (e.status !== undefined) return false;
    const s = midStreamStatus(e);
    return s === 408 || s === 429 || (s !== undefined && s >= 500);
  }
  // Only the transport's TypeError: a TypeError from anywhere else is a bug, and retrying a bug ten times
  // with backoff would bury it.
  return e instanceof TypeError &&
    /body|connection|network|terminated|socket|reset/i.test(e.message);
}

/**
 * An OpenAI-compatible error as a `ProviderRejection`, or undefined when it is not a refusal of the
 * request. Classified from `APIError.status` — the HTTP status the SDK received — never from the words:
 * a 429 stays a throttle whatever its message says, and the SDK has already spent its ten retries on it.
 *
 * Located from, in order: the tool-pairing message (by call id), then the error's `param`
 * (`messages.[N].content.[M]`), then a path in the message, then — the fallback this file gained on
 * 2026-10-03 — the part TYPES the refusal says it accepts (`unlistedPart` below, measured on
 * SiliconFlow, which names no field at all). The first two map what OpenAI documents (`param` names
 * the offending field on `invalid_request_error`); a vLLM 400 usually carries `param: null` and prose,
 * and prose naming neither a field nor a type locates nothing, so nothing is touched.
 */
export function openAIRejection(
  e: unknown,
  wire: Wire[],
  origins: WeakMap<object, Culprit>,
  /** The request's own messages, for the fallback's oldest-first walk (`unlocated`). Optional because a
   * caller that has only the wire still gets every branch that NAMES a block; without it a refusal that
   * names nothing is left unrepaired, exactly as before. */
  request: readonly ChatMessage[] = [],
): ProviderRejection | undefined {
  if (!(e instanceof OpenAI.APIError)) return undefined;
  const status = e.status ?? midStreamStatus(e);
  if (!isInvalidStatus(status)) return undefined;
  const message = e.message;

  /**
   * THE PART THE ENDPOINT WILL NOT TAKE, when its refusal names the part TYPES it accepts instead of a
   * field — the one refusal shape prose has to carry.
   *
   * MEASURED live 2026-10-03 against SiliconFlow (an `openai`-protocol entry aimed at its endpoint), four
   * requests: a
   * text-only message 200; a message carrying a `file` part 400; the same part inside a `tool` message
   * 400; an `image_url` part inside a `tool` message 200. The refusal is the whole body, verbatim, with
   * `param: null` and no path in it:
   *
   *     {"code":20029,"message":"Only text and image_url are supported.","data":null}
   *
   * So nothing above located it and the session was UNRECOVERABLE — the document block is re-sent with
   * every request, so the message asking for this fix was refused too. The types come out of the
   * refusal's own words because that is where the endpoint put them, and a part whose type is not among
   * them is one only THIS adapter could have built. `parts()` emits text and image_url — no `file` part
   * exists since 2026-10-05 (`documentNote`) — so what this still catches is the other end of the same
   * measurement: an endpoint whose line takes TEXT ONLY refuses an `image_url` part in exactly these
   * words (`Only text is supported.`), and with this the image is quarantined instead of killing the run.
   *
   * A BLOCK, or nothing. A message-level culprit would take out a tool result's whole content, its value
   * with it, and where no part is the thing at fault nothing may be touched.
   */
  const unlistedPart = (): Culprit | undefined => {
    const named = /only\s+(.+?)\s+(?:are|is)\s+supported/i.exec(message)?.[1];
    const supported = new Set(
      (named?.match(/[A-Za-z_][A-Za-z0-9_]*/g) ?? []).filter((t) => t !== "and" && t !== "or"),
    );
    if (!supported.size) return undefined;
    for (const w of wire) {
      if (!Array.isArray(w.content)) continue;
      for (const part of w.content as Wire[]) {
        if (typeof part?.type !== "string" || supported.has(part.type)) continue;
        const at = origins.get(part);
        return at && at.block !== undefined ? at : undefined;
      }
    }
    return undefined;
  };

  const find = (): Culprit | undefined => {
    const ids = /did not have response messages: (.+)$/.exec(message)?.[1]?.split(/,\s*/);
    if (ids) {
      if (ids.length !== 1) return undefined;
      const owner = wire.find((w) => (w.tool_calls ?? []).some((c: Wire) => c.id === ids[0]));
      const o = owner && origins.get(owner);
      return o ? { index: o.index, toolCallId: ids[0] } : undefined;
    }
    const path = wirePath(typeof e.param === "string" ? e.param : "") ?? wirePath(message);
    if (!path) return unlistedPart();
    const w = wire[path.message];
    if (!w) return undefined;
    if (path.block !== undefined && Array.isArray(w.content)) {
      const part = w.content[path.block];
      return part ? origins.get(part) ?? origins.get(w) : undefined;
    }
    return origins.get(w);
  };

  /**
   * THE FALLBACK: a 400 that names no field, no path and no part type, on a request that carries an
   * attachment (`rejection.ts` `allAttachments` says why every attachment is set aside at once).
   *
   * MEASURED 2026-11-29, DeepSeek 4.1 Flash through SiliconFlow, a real phone photo:
   *
   *     400 The declared image MIME type (image/jpeg) does not match the actual image format (mpo);
   *         the image_url data URL must declare the real image format.
   *
   * No `param`, no `messages[i].content[j]` in the words, no part types — so every branch above returned
   * nothing and the session was dead: the picture rides in the history, so the message asking for the fix
   * was refused too. (The SENDER half is fixed — a multi-picture JPEG goes as its first frame — which
   * stops that sentence, not the class: an endpoint that refuses an attachment for a reason it does not
   * locate is the same fatal shape.)
   *
   * Read off the REQUEST, oldest first, and NOT off the wire: a culprit is an index into the array the
   * agent will quarantine, and the wire is a different list (the system message leaves it, tool results
   * merge, a text-only message becomes a string) — `rejection.ts` `attachmentCulprits` says what that cost.
   */
  const unlocated = (): Culprit[] => {
    // A document block has no part on this wire (`documentNote`): it travels as a note in the text, so
    // the only attachment an OpenAI refusal can be about is an image. Nothing here is guessed past that.
    return allAttachments(attachmentCulprits(request));
  };

  const named = find();
  const fallback = named ? undefined : unlocated();
  return new ProviderRejection(message, "openai", status as number, named ?? fallback?.[0], {
    cause: e,
    ...(fallback ? { fallback: { culprits: fallback } } : {}),
  });
}
