// deno-lint-ignore-file no-explicit-any -- decoded JSON from the wire and wire blocks; narrowing buys nothing.
/**
 * The Anthropic Messages API, direct: `anthropic:MODEL` (api.anthropic.com, key from `ANTHROPIC_API_KEY`) or
 * `anthropic:MODEL@URL` for a proxy speaking the same API. `POST {base}/v1/messages`, `stream: true`.
 *
 * **Raw `fetch` and a hand-rolled SSE reader, no SDK.** What `@anthropic-ai/sdk` would bring is a retry loop,
 * a stream iterator and types — and the first two are exactly what loom must keep in charge of: the stall
 * rule is SILENCE, measured per event (`retry.ts`), and a retry announces itself on stderr (`backoffMs`).
 * An SDK's own loop would have to be turned off (`maxRetries: 0`) and its iterator trusted not to swallow
 * an abort (the openai client's does — `~/.loom/library/bedrock-converse-stream-silences`). What is left
 * is one POST and a line-oriented parse, ~60 lines here, against a dependency and its update churn.
 *
 * Feature for feature it follows `bedrock.ts`, which is the same models through Converse:
 *
 *     Bedrock (Converse)                    here (Messages)
 *     cachePoint after system + 3 rolling   cache_control: ephemeral on the same blocks (`cachePositions`)
 *     reasoningContent first, signed        thinking / redacted_thinking first, verbatim
 *     anthropic_beta fine-grained tools     the same beta, as the `anthropic-beta` header
 *     thinking adaptive/summarized, Opus 5  the same field, same models
 *     ValidationException -> rejection      400/413/422 (invalid_request_error...) -> `ProviderRejection`
 *     SDK retries before the stream         this file's `#send`: 408/409/429/5xx/529 and the network,
 *                                           `ATTEMPTS` of them, honouring retry-after (to 60 s)
 *     exception events mid-stream           SSE `error` events: overloaded / api / rate_limit / timeout
 *     no messageStop = truncated            no message_stop = truncated
 *
 * One thing Converse takes that Messages does not: Office documents (doc/docx/xls/xlsx). Messages reads
 * PDF (base64) and plain text; the rest become a note saying so rather than a refusal (`documentBlock`).
 */
import { decodeBase64 } from "@std/encoding/base64";
// THE ENDPOINT'S ONE LITERAL, which lives in `config.ts` so the kind table can state it without loading
// an adapter (`config.ts`'s own note says why the edge runs this way and not the other).
import { ANTHROPIC_URL } from "./config.ts";
import { ANTHROPIC_LIMITS } from "./attachment_limits.ts";
import { capAttachments } from "./attachment_cap.ts";
import { BEDROCK_DEFAULT_MAX_TOKENS } from "./bedrock_limits.ts";
import {
  acceptsTtl,
  cachePositions,
  cacheTtls,
  lastAssistantIndex,
  ttlField,
} from "./cache_points.ts";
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
import {
  abortableSleep,
  ATTEMPTS,
  backoffMs,
  MidStreamError,
  ReasoningOnlyTurn,
  retryAfterMs,
  StreamTruncatedError,
  withMidStreamRetry,
} from "./retry.ts";
import { metaLine } from "./tool_meta.ts";
import { oldest, parseToolInput } from "./shared.ts";
import type { AssistantTurn, ChatMessage, GenerateOptions, Provider } from "./types.ts";

// `ANTHROPIC_URL` is IMPORTED (see the import at the top of this file): one literal, on the side of the
// edge that loads no adapter.
const ANTHROPIC_VERSION = "2023-06-01";
/** Where the key comes from — named in every authentication error, because that is the fix. */
export const KEY_VAR = "ANTHROPIC_API_KEY";
/** Tool input STREAMS instead of arriving as one burst after a long silence (`bedrock.ts` `streamingFields`,
 * measured there: a 31.6 s gap became 1.6 s). */
export const TOOL_STREAMING_BETA = "fine-grained-tool-streaming-2025-05-14";

type Block = Record<string, any>;

/** `{base}/v1/messages`. A base that already ends in `/v1` is taken as meaning the same thing. */
export function messagesUrl(base: string): string {
  return base.trim().replace(/\/+$/, "").replace(/\/v1$/, "") + "/v1/messages";
}

// ── transcript -> request ────────────────────────────────────────────────────────────────────────

/** Plain-text document formats: sent as a `text` document source, which is what Messages reads them as. */
const TEXT_DOCUMENTS = new Set(["txt", "md", "csv", "html"]);

/**
 * A loom document block as a Messages content block. PDF is native (base64); txt/md/csv/html are sent as
 * a `text` source (decoded here). Office formats have no Messages equivalent — Converse reads them,
 * Messages does not — so they become a note the model can read and act on, NOT a block the API would
 * refuse and keep refusing on every later request.
 */
export function documentBlock(b: Block): Block {
  const title = String(b.name || "document");
  if (b.format === "pdf") {
    return {
      type: "document",
      source: { type: "base64", media_type: "application/pdf", data: b.data },
      title,
    };
  }
  if (TEXT_DOCUMENTS.has(b.format)) {
    const text = new TextDecoder().decode(decodeBase64(b.data ?? ""));
    if (!text.trim()) return { type: "text", text: `[loom] ${title} is an empty document.` };
    return {
      type: "document",
      source: { type: "text", media_type: "text/plain", data: text },
      title,
    };
  }
  return {
    type: "text",
    text:
      `[loom] ${title} is a ${b.format} document, which the Anthropic Messages API cannot read ` +
      `(it takes PDF and plain text), so it was not sent. Convert it to PDF or text and attach that.`,
  };
}

function toBlocks(content: unknown): Block[] {
  if (typeof content === "string") return [{ type: "text", text: content }];
  return ((content as Block[]) ?? []).map((b) => {
    if (b.type === "image") {
      return { type: "image", source: { type: "base64", media_type: b.media_type, data: b.data } };
    }
    if (b.type === "document") return documentBlock(b);
    return { type: "text", text: typeof b.text === "string" ? b.text : String(b.text ?? "") };
  });
}

const isThinking = (b: Block) => b.type === "thinking" || b.type === "redacted_thinking";

/**
 * The blank-text rules, as `bedrock.ts` `nonBlank` keeps them (same models, same refusals, measured there):
 * a `""` text block is refused wherever it sits, and a message whose only words are whitespace is refused
 * too. A message left with nothing to say gets a placeholder that says so — never dropped, because dropping
 * a message silently changes what the model is told happened. Thinking is not "saying" anything.
 */
function nonBlank(blocks: Block[], role: "user" | "assistant"): Block[] {
  const kept = blocks.filter((b) => !(b.type === "text" && b.text === ""));
  const says = kept.some((b) => !isThinking(b) && (b.type !== "text" || b.text.trim()));
  if (says) return kept;
  return [
    ...kept.filter(isThinking),
    { type: "text", text: role === "user" ? "(empty message)" : "(no text)" },
  ];
}

/**
 * What goes back FIRST in an assistant turn: its thinking, with the signature, exactly as it came.
 *
 * `reasoning.blocks` when the turn had more than one thinking block or a redacted one (`AssistantTurn`),
 * else the one signed block `text`/`signature` describe. Reasoning with NO signature is not sent: it came
 * from another provider (vLLM's plain `reasoning_content`, after a provider switch), Messages refuses a
 * thinking block it cannot verify, and a refused block in the history is refused on every later turn.
 * Copies, so nothing added to the request (a cache mark) can reach the transcript.
 */
export function thinkingBlocks(r: AssistantTurn["reasoning"] | undefined): Block[] {
  if (!r) return [];
  if (Array.isArray(r.blocks) && r.blocks.length) {
    return r.blocks
      .filter((b) =>
        (b.type === "thinking" && typeof b.signature === "string" && b.signature) ||
        (b.type === "redacted_thinking" && typeof b.data === "string" && b.data)
      )
      .map((b) =>
        b.type === "thinking"
          ? { type: "thinking", thinking: b.thinking ?? "", signature: b.signature }
          : { type: "redacted_thinking", data: b.data }
      );
  }
  if (!r.signature) return [];
  return [{ type: "thinking", thinking: r.text ?? "", signature: r.signature }];
}

/** A block a cache mark may sit on: real content — not thinking (the API refuses to cache it directly),
 * and not blank text. */
function cacheable(b: Block): boolean {
  return !isThinking(b) && !(b.type === "text" && !String(b.text ?? "").trim());
}

/**
 * loom transcript -> Messages `{system, messages}`. The same fold as `bedrock.ts` `toConverse`, block for
 * block, and the same `origins` map from each wire message/block back to the transcript, so a refusal that
 * names `messages.4.content.1` can be quarantined: attachments capped per request first (`capAttachments`,
 * under `ANTHROPIC_LIMITS`), tool calls paired (`pairToolCalls`), the system message lifted out, a run of
 * tool results folded into one user message, blank text guarded.
 *
 * The prompt cache, always: `cache_control: {type: "ephemeral"}` on the last system block and on the last cacheable block of
 * each message `cachePositions` picks — the four places Bedrock puts its four `cachePoint`s, and the API's
 * own maximum of four.
 */
export function toAnthropic(
  transcript: ChatMessage[],
  origins?: WeakMap<object, Culprit>,
  /** Give the marks lifetimes (`cacheTtls`), as `toConverse` does: only where `acceptsTtl`. */
  long = false,
): { system: Block[]; messages: Block[] } {
  const system: Block[] = [];
  const out: Block[] = [];
  const paired = pairToolCalls(capAttachments(transcript, ANTHROPIC_LIMITS).messages);
  const messages = paired.messages;
  const note = (o: object, c: Culprit | undefined) => {
    if (origins && c && c.index >= 0) origins.set(o, c);
  };
  const blockOrigin = (i: number, j: number): Culprit => {
    const at = paired.origin[i];
    const whole = paired.rewritten.has(i) || typeof messages[i].content === "string";
    return whole ? { index: at } : { index: at, block: j };
  };
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    if (m.role === "system") {
      const text = typeof m.content === "string"
        ? m.content
        : toBlocks(m.content).filter((b) => b.type === "text").map((b) => b.text).join("\n");
      if (text.trim()) system.push({ type: "text", text });
    } else if (m.role === "user") {
      const blocks = toBlocks(m.content);
      blocks.forEach((b, j) => note(b, blockOrigin(i, j)));
      const msg = { role: "user", content: nonBlank(blocks, "user") };
      note(msg, { index: paired.origin[i] });
      out.push(msg);
    } else if (m.role === "tool") {
      // Every tool_result answering one assistant turn in ONE user message, as Converse requires too.
      const results: Block[] = [];
      const from: number[] = [];
      while (i < messages.length && messages[i].role === "tool") {
        const t = messages[i];
        const inner = toBlocks(t.content);
        inner.forEach((b, j) => note(b, blockOrigin(i, j)));
        // A "" text block is refused inside a tool_result too; an EMPTY result ([]) is not.
        const content = inner.filter((b) => !(b.type === "text" && b.text === ""));
        // The metadata line, after the value, newline-led — `bedrock.ts` says why (`./tool_meta.ts`).
        const line = metaLine(t.meta);
        if (line) content.push({ type: "text", text: (content.length ? "\n" : "") + line });
        const block = { type: "tool_result", tool_use_id: t.tool_call_id, content };
        note(block, { index: paired.origin[i] });
        results.push(block);
        from.push(paired.origin[i]);
        i++;
      }
      i--;
      const msg = { role: "user", content: results };
      if (from.length === 1) note(msg, { index: from[0] });
      out.push(msg);
    } else if (m.role === "assistant") {
      const at = paired.origin[i];
      const content: Block[] = [];
      for (const t of thinkingBlocks(m.reasoning)) {
        content.push(t);
        note(t, { index: at, part: "reasoning" });
      }
      const text = typeof m.content === "string"
        ? m.content
        : toBlocks(m.content).filter((b) => b.type === "text").map((b) => b.text).join("");
      if (text) {
        content.push({ type: "text", text });
        note(content[content.length - 1], { index: at, part: "text" });
      }
      // The transcript stores calls in OpenAI shape ({id, function: {name, arguments: "<json>"}}); Messages
      // wants a name and an OBJECT.
      for (const c of m.tool_calls ?? []) {
        const name = c.function?.name ?? c.name;
        const raw = c.function?.arguments ?? c.arguments ?? {};
        let input = raw;
        if (typeof raw === "string") {
          try {
            input = JSON.parse(raw || "{}");
          } catch {
            // NOT the case `openai.ts` `parseCompletion` answers: this is the REPLAY fold, so nothing read
            // here is ever executed, and `tool_use.input` must be an OBJECT — the alternative to `{}` is
            // dropping the block, which orphans its `tool_result` and is refused. A transcript written by
            // this version cannot hold a truncated string anyway: such a call is answered as it arrives
            // (`types.ts` `ToolCall.unparsed`) and stored as `{}`.
            input = {};
          }
        }
        if (!input || typeof input !== "object" || Array.isArray(input)) input = {};
        content.push({ type: "tool_use", id: c.id, name, input });
        note(content[content.length - 1], { index: at, toolCallId: c.id });
      }
      const msg = { role: "assistant", content: nonBlank(content, "assistant") };
      note(msg, { index: at });
      out.push(msg);
    }
  }
  // Messages wants the conversation to OPEN with the user. Converse was measured to accept an assistant
  // opening; this API is not measured (no key), so the request gets a user turn in front — never the
  // transcript, and noted nowhere, so a refusal naming it repairs nothing.
  if (out[0]?.role === "assistant") {
    out.unshift({ role: "user", content: [{ type: "text", text: "(conversation continues)" }] });
  }
  if (system.length) {
    system[system.length - 1].cache_control = {
      type: "ephemeral",
      ...ttlField(long ? "1h" : undefined),
    };
  }
  const ttls = cacheTtls(cachePositions(out.length, lastAssistantIndex(out)), out.length, long);
  for (const [i, ttl] of ttls) {
    const content = out[i].content as Block[];
    for (let j = content.length - 1; j >= 0; j--) {
      if (cacheable(content[j])) {
        content[j].cache_control = { type: "ephemeral", ...ttlField(ttl) };
        break;
      }
    }
  }
  return { system, messages: out };
}

/** The thinking field — `bedrock.ts` `streamingFields` sends it for exactly these models (Opus 5 thinks
 * silently otherwise; others refuse `adaptive`). */
function thinkingField(model: string): Block | undefined {
  return /claude-opus-5/.test(model) ? { type: "adaptive", display: "summarized" } : undefined;
}

/** The request body. `max_tokens` ALWAYS — the API requires it, and loom's default leaves room for thinking. */
export function requestBody(
  model: string,
  system: Block[],
  messages: Block[],
  tools: unknown[],
  maxTokens: number,
): Block {
  const body: Block = { model, max_tokens: maxTokens, messages, stream: true };
  if (system.length) body.system = system;
  if (tools?.length) {
    body.tools = (tools as { name: string; description?: string; parameters?: unknown }[]).map((
      t,
    ) => ({
      name: t.name,
      description: t.description ?? "",
      input_schema: t.parameters ?? { type: "object", properties: {} },
    }));
  }
  const thinking = thinkingField(model);
  if (thinking) body.thinking = thinking;
  return body;
}

// ── the stream ───────────────────────────────────────────────────────────────────────────────────

/** The body failed UNDER the stream — a reset, a closed socket. What a new request can fix. */
class StreamReadError extends Error {
  override name = "StreamReadError";
}

/**
 * Server-sent events off a byte stream: `event:` / `data:` fields, events separated by a blank line, `\n`,
 * `\r\n` or `\r` line ends (a `\r\n` split across two reads is held, not read as two line ends), comments
 * (`:`) skipped, a trailing unterminated event discarded as the SSE spec says. A read that FAILS becomes
 * `StreamReadError`; stopping early cancels the body, which frees the connection.
 */
export async function* sseEvents(
  body: ReadableStream<Uint8Array>,
): AsyncGenerator<{ event: string; data: string }> {
  const reader = body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  let done = false;
  try {
    for (;;) {
      let r: ReadableStreamReadResult<Uint8Array>;
      try {
        r = await reader.read();
      } catch (e) {
        throw new StreamReadError(
          "anthropic: the stream broke mid-answer: " + (e instanceof Error ? e.message : String(e)),
          { cause: e },
        );
      }
      if (r.done) {
        done = true;
        break;
      }
      buf += dec.decode(r.value, { stream: true });
      const hold = buf.endsWith("\r") ? "\r" : "";
      buf = (hold ? buf.slice(0, -1) : buf).replace(/\r\n?/g, "\n") + hold;
      for (let at = buf.indexOf("\n\n"); at >= 0; at = buf.indexOf("\n\n")) {
        const ev = parseEvent(buf.slice(0, at));
        buf = buf.slice(at + 2);
        if (ev) yield ev;
      }
    }
  } finally {
    if (!done) await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function parseEvent(raw: string): { event: string; data: string } | undefined {
  let event = "message";
  const data: string[] = [];
  for (const line of raw.split("\n")) {
    if (!line || line.startsWith(":")) continue;
    const colon = line.indexOf(":");
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? "" : line.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    if (field === "event") event = value;
    else if (field === "data") data.push(value);
  }
  return data.length ? { event, data: data.join("\n") } : undefined;
}

/**
 * An error the API REPORTED — in an HTTP error body before the stream, or as an SSE `error` event inside
 * it (then `status` is undefined, as mid-stream failures are on both SDK paths). `message` is the API's
 * own words, unchanged: a `ProviderRejection` carries them to the person as they were.
 */
export class AnthropicError extends Error {
  override name = "AnthropicError";
  constructor(
    readonly type: string,
    message: string,
    readonly status?: number,
    /** The wait the response asked for (`retryAfterMs`), when it named one. */
    readonly retryAfter?: number,
    /** The API's `x-should-retry` header, when sent: it overrides the status rule either way. */
    readonly shouldRetry?: boolean,
  ) {
    super(message);
  }
}

/** The documented error types and the status each means — how a mid-stream error, which has no status,
 * is classified exactly like the same error at stream start. */
const TYPE_STATUS: Record<string, number> = {
  invalid_request_error: 400,
  authentication_error: 401,
  billing_error: 402,
  permission_error: 403,
  not_found_error: 404,
  request_too_large: 413,
  rate_limit_error: 429,
  api_error: 500,
  timeout_error: 504,
  overloaded_error: 529,
};

function statusOf(e: AnthropicError): number | undefined {
  return e.status ?? TYPE_STATUS[e.type];
}

/** The statuses a new request can fix — the official clients' rule: 408, 409, 429 and every 5xx (529
 * "overloaded" included). Everything else fails the same way next time. */
export function transientStatus(s: number | undefined): boolean {
  return s === 408 || s === 409 || s === 429 || (s !== undefined && s >= 500);
}

/**
 * The events of one streamed answer, assembled into the Message a non-streamed call returns. `onEvent`
 * fires for EVERY event, `ping` included — the stall rule is silence, and a ping is not silence.
 *
 * NO `message_stop`, NO ANSWER: a stream that just ends is a dropped connection (`StreamTruncatedError`,
 * which the mid-stream retry takes), never a short answer. No events at all is a server that does not
 * stream — said, and not retried.
 */
export async function assembleMessage(
  events: AsyncIterable<{ event: string; data: string }>,
  onEvent?: () => void,
): Promise<Block> {
  let msg: Block = {};
  const blocks = new Map<number, Block>();
  const inputs = new Map<number, string>();
  let stopped = false;
  let n = 0;
  for await (const ev of events) {
    n++;
    onEvent?.();
    if (ev.event === "ping") continue;
    let d: Block;
    try {
      d = JSON.parse(ev.data);
    } catch {
      throw new Error(`anthropic: an unreadable '${ev.event}' event: ${ev.data.slice(0, 200)}`);
    }
    switch (d.type ?? ev.event) {
      case "message_start":
        msg = { ...d.message, content: [] };
        break;
      case "content_block_start": {
        const b = { ...d.content_block };
        if (b.type === "tool_use") inputs.set(d.index, "");
        blocks.set(d.index, b);
        break;
      }
      case "content_block_delta": {
        const b = blocks.get(d.index);
        const x = d.delta ?? {};
        if (!b) break;
        if (x.type === "text_delta") b.text = (b.text ?? "") + x.text;
        else if (x.type === "input_json_delta") {
          inputs.set(d.index, (inputs.get(d.index) ?? "") + x.partial_json);
        } else if (x.type === "thinking_delta") b.thinking = (b.thinking ?? "") + x.thinking;
        else if (x.type === "signature_delta") b.signature = (b.signature ?? "") + x.signature;
        break;
      }
      case "content_block_stop": {
        const b = blocks.get(d.index);
        if (b?.type === "tool_use") b.input = parseToolInput(inputs.get(d.index) ?? "");
        break;
      }
      case "message_delta":
        if (d.delta?.stop_reason !== undefined) msg.stop_reason = d.delta.stop_reason;
        // Present only on a refusal, naming its category and explanation ("Streaming refusals").
        if (d.delta?.stop_details) msg.stop_details = d.delta.stop_details;
        if (d.usage) {
          // Cumulative counts; a field the delta leaves null keeps message_start's value.
          const u: Block = { ...(msg.usage ?? {}) };
          for (const [k, v] of Object.entries(d.usage)) if (v !== null && v !== undefined) u[k] = v;
          msg.usage = u;
        }
        break;
      case "message_stop":
        stopped = true;
        break;
      case "error":
        throw new AnthropicError(d.error?.type ?? "error", d.error?.message ?? ev.data);
      default:
        // New event types are documented as possible; an unknown one is not an error.
        break;
    }
  }
  if (n === 0) {
    throw new Error(
      "anthropic: the endpoint answered a streaming request with no stream events — it may not " +
        "speak the Messages streaming protocol, or the connection closed before the first event",
    );
  }
  for (const [i, b] of blocks) {
    if (b.type === "tool_use" && b.input === undefined) {
      b.input = parseToolInput(inputs.get(i) ?? "");
    }
  }
  if (!stopped) throw new StreamTruncatedError("anthropic");
  msg.content = [...blocks.entries()].sort(([a], [b]) => a - b).map(([, b]) => b);
  return msg;
}

/**
 * A Message as an `AssistantTurn` — `bedrock.ts` `parseTurn`'s rules: an empty turn (no text, no tool call)
 * is an error naming `stop_reason`; usage is `input` (uncached, billed at full price), `output`, and
 * `cacheRead` / `cacheWrite` when non-zero; `reasoning` is the first signed thinking block, plus every
 * thinking block verbatim when there was more than that one (`AssistantTurn.reasoning.blocks`).
 */
export function parseMessage(msg: Block, maxTokens?: number): AssistantTurn {
  const content: Block[] = msg.content ?? [];
  const text = content.filter((b) => b.type === "text").map((b) => b.text ?? "").join("");
  const toolCalls = content.filter((b) => b.type === "tool_use").map((b, j) => ({
    id: b.id ?? `t${j}`,
    name: b.name,
    arguments: (b.input ?? {}) as Record<string, unknown>,
  }));
  const thinking = content.filter(isThinking);
  // A REFUSAL, whatever arrived before it: the documented shape carries partial text ("Hello..") beside
  // `stop_reason: "refusal"`, and that text is not an answer. `stop_details` may have null fields.
  if (msg.stop_reason === "refusal") {
    const d = msg.stop_details ?? {};
    throw new ContentRefusal(
      "anthropic",
      "stop_reason: refusal" + (d.category ? ", category " + d.category : ""),
      d.explanation ?? undefined,
    );
  }
  const u = msg.usage ?? {};
  const usage = {
    input: u.input_tokens ?? 0,
    output: u.output_tokens ?? 0,
    ...(u.cache_read_input_tokens ? { cacheRead: u.cache_read_input_tokens } : {}),
    ...(u.cache_creation_input_tokens ? { cacheWrite: u.cache_creation_input_tokens } : {}),
    ...(u.cache_creation?.ephemeral_1h_input_tokens
      ? { cacheWrite1h: u.cache_creation.ephemeral_1h_input_tokens }
      : {}),
  };
  if (!text && !toolCalls.length) {
    const why = msg.stop_reason ?? "unknown";
    const message =
      `anthropic returned an empty turn (stop_reason: ${why}) — no text and no tool call` +
      (thinking.length
        ? `, only thinking (${msg.usage?.output_tokens ?? "?"} output tokens)`
        : "") +
      (why === "max_tokens" ? `; raise --max-tokens above ${maxTokens ?? "the default"}` : "");
    // The thinking ran into the cap: a second draw can answer (`ReasoningOnlyTurn`, retried by the agent).
    if (thinking.length && why === "max_tokens") throw new ReasoningOnlyTurn(message, usage);
    throw new Error(message);
  }
  const first = thinking.find((b) => b.type === "thinking");
  const whole = thinking.map((b) =>
    b.type === "thinking"
      ? { type: "thinking", thinking: b.thinking ?? "", signature: b.signature ?? "" }
      : { type: "redacted_thinking", data: b.data }
  );
  const reasoning =
    first?.thinking || first?.signature || whole.length > 1 || (whole.length && !first)
      ? {
        text: first?.thinking ?? "",
        ...(first?.signature ? { signature: first.signature } : {}),
        ...(whole.length > 1 || !first ? { blocks: whole } : {}),
      }
      : undefined;
  return {
    text,
    toolCalls,
    ...(reasoning ? { reasoning } : {}),
    usage,
  };
}

// ── refusals ─────────────────────────────────────────────────────────────────────────────────────

/** Is this mid-stream failure one a NEW request can fix? A transient `error` event, a stream that ended
 * with no `message_stop`, a body read that failed. */
export function midStreamTransient(e: unknown): boolean {
  if (e instanceof StreamTruncatedError || e instanceof StreamReadError) return true;
  return e instanceof AnthropicError && e.status === undefined && transientStatus(statusOf(e));
}

/**
 * An API error as a `ProviderRejection`, or undefined when it is not a refusal of the REQUEST. Classified
 * by STATUS (the HTTP status, or the error type's when it came mid-stream) — never by the words, so a
 * throttle is never read as poison — then LOCATED from the words against the request that was sent:
 *
 *     "messages.N.content.M...: ..." (a path)                  that block (or message)
 *     "`tool_use` ids were found without `tool_result`..."     the call, by id — when exactly one
 *     "unexpected `tool_use_id` found in `tool_result`..."     the result, by id — when exactly one
 *     "text content blocks must contain non-whitespace text"   the all-whitespace message, if only one
 *     "Could not process image"                                the image, if only one
 *     "Too much media: N document pages + M images > L"        the OLDEST attachment spending the budget
 *     "... more than / maximum of N images|PDF pages ..."      the OLDEST image / PDF
 *     "prompt is too long: N tokens > M maximum"               NOTHING — no block is wrong, the history
 *                                                              is long; quarantining one would delete
 *                                                              content to fix nothing
 */
export function anthropicRejection(
  e: unknown,
  wire: Block[],
  origins: WeakMap<object, Culprit>,
  /** The request's own messages, for the fallback's oldest-first walk. Optional: without it, a refusal
   * that names nothing is left unrepaired, exactly as before. */
  request: readonly ChatMessage[] = [],
): ProviderRejection | undefined {
  if (!(e instanceof AnthropicError)) return undefined;
  const status = statusOf(e);
  if (!isInvalidStatus(status)) return undefined;
  const named = locate(e.message, wire, origins);

  const tooLong = /prompt is too long/i.test(e.message);
  const fallback = named || tooLong ? undefined : allAttachments(attachmentCulprits(request));
  return new ProviderRejection(e.message, "anthropic", status!, named ?? fallback?.[0], {
    cause: e,
    ...(fallback ? { fallback: { culprits: fallback } } : {}),
  });
}

function locate(
  message: string,
  wire: Block[],
  origins: WeakMap<object, Culprit>,
): Culprit | undefined {
  const one = (xs: object[]) => (xs.length === 1 ? origins.get(xs[0]) : undefined);
  const all = wire.flatMap((m) => (m.content ?? []) as Block[]);
  if (/prompt is too long/i.test(message)) return undefined;
  const unanswered = /ids were found without `tool_result` blocks immediately after: (.+?)\. Each/
    .exec(message);
  if (unanswered) {
    const ids = unanswered[1].split(/,\s*/);
    return ids.length === 1
      ? one(all.filter((b) => b.type === "tool_use" && b.id === ids[0]))
      : undefined;
  }
  const unasked = /unexpected `tool_use_id` found in `tool_result` blocks: (.+?)\. Each/.exec(
    message,
  );
  if (unasked) {
    const ids = unasked[1].split(/,\s*/);
    return ids.length === 1
      ? one(all.filter((b) => b.type === "tool_result" && b.tool_use_id === ids[0]))
      : undefined;
  }
  // THE COUNT REFUSALS first: they may carry a path too ("messages.0.content: ..."), and the path would
  // name a message when the culprit is the oldest attachment.
  const media = /Too much media: (\d+) document pages \+ (\d+) images > (\d+)/.exec(message);
  if (media) {
    const [pages, images, max] = media.slice(1).map(Number);
    const pdfs = attachments(wire, "pdf");
    const candidates = pages > max
      ? pdfs
      : images > max
      ? attachments(wire, "image")
      : [...(images ? attachments(wire, "image") : []), ...(pages ? pdfs : [])];
    return oldest(attachments(wire, "any").filter((b) => candidates.includes(b)), origins);
  }
  if (
    /(?:more than|maximum of|maximum number of images is) \d+ (?:images|PDF pages)|Too many images/i
      .test(message)
  ) {
    return oldest(attachments(wire, /PDF/.test(message) ? "pdf" : "image"), origins);
  }
  const path = wirePath(message);
  if (path) {
    const m = wire[path.message];
    if (!m) return undefined;
    if (path.block === undefined) return origins.get(m);
    const b = (m.content as Block[])[path.block];
    return b ? origins.get(b) : undefined;
  }
  if (/text content blocks must contain non-whitespace text/.test(message)) {
    return one(
      wire.filter((m) =>
        (m.content as Block[]).every((b) => b.type === "text" && !String(b.text).trim())
      ),
    );
  }
  if (/Could not process image/.test(message)) return one(attachments(wire, "image"));
  return undefined;
}

/** Every image / PDF (`any`: every image or document) in the request, oldest first, inside tool results too. */
function attachments(wire: Block[], kind: "image" | "pdf" | "any"): Block[] {
  const is = (b: Block) =>
    kind === "image"
      ? b.type === "image"
      : kind === "pdf"
      ? b.type === "document" && b.source?.media_type === "application/pdf"
      : b.type === "image" || b.type === "document";
  return wire.flatMap((m) => (m.content ?? []) as Block[]).flatMap((b) =>
    b.type === "tool_result" ? ((b.content ?? []) as Block[]).filter(is) : is(b) ? [b] : []
  );
}

/** A refused key, named as what to fix. Not retried: a bad key fails identically next time. */
function authError(e: AnthropicError, keySet: boolean): Error {
  return new Error(
    `anthropic: ${
      statusOf(e)
    } ${e.type}: ${e.message} — the key is read from ${KEY_VAR}, which is ` +
      (keySet ? "set, and was refused: check it is a valid key for this endpoint" : "not set"),
    { cause: e },
  );
}

async function httpError(res: Response): Promise<AnthropicError> {
  const text = await res.text().catch(() => "");
  let type = "http_error";
  let message = text.slice(0, 500) || res.statusText || "HTTP " + res.status;
  try {
    const j = JSON.parse(text);
    if (j?.error?.type) type = j.error.type;
    if (typeof j?.error?.message === "string") message = j.error.message;
  } catch {
    // Not JSON (a proxy's HTML page): the text is the best there is.
  }
  const should = res.headers.get("x-should-retry");
  return new AnthropicError(
    type,
    message,
    res.status,
    retryAfterMs(res.headers),
    should === "true" ? true : should === "false" ? false : undefined,
  );
}

// ── the provider ─────────────────────────────────────────────────────────────────────────────────

export interface AnthropicOptions {
  /** A proxy speaking the Messages API (`anthropic:MODEL@URL`). Default `ANTHROPIC_URL`. */
  baseUrl?: string;
  /** Sent as `x-api-key`; omitted when undefined (a proxy that authenticates for us). */
  apiKey?: string;
  /** `max_tokens`, always sent. Default `AnthropicProvider.DEFAULT_MAX_TOKENS`. */
  maxTokens?: number;
  /** Requests before the stream starts, in all (429/5xx/network). Default `ATTEMPTS`. A TEST SEAM. */
  attempts?: number;
  /** Requests a stream failing mid-answer gets, in all. Default `ATTEMPTS`. A TEST SEAM. */
  midStreamTries?: number;
  /** The pre-stream backoff's sleep. A TEST SEAM, so a retry-after can be observed without waiting it. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

export class AnthropicProvider implements Provider {
  readonly attachmentLimits = ANTHROPIC_LIMITS;
  /** The same models as Bedrock's Claude path, so the same room for thinking (`bedrock_limits.ts`). */
  static readonly DEFAULT_MAX_TOKENS = BEDROCK_DEFAULT_MAX_TOKENS;
  readonly url: string;
  #key?: string;
  #maxTokens: number;
  #attempts: number;
  #midStreamTries: number;
  #sleep: (ms: number, signal?: AbortSignal) => Promise<void>;

  constructor(readonly model: string, o: AnthropicOptions = {}) {
    if (!model?.trim()) throw new Error("anthropic: no model. Write anthropic:MODEL");
    this.url = messagesUrl(o.baseUrl || ANTHROPIC_URL);
    this.#key = o.apiKey || undefined;
    this.#maxTokens = o.maxTokens ?? AnthropicProvider.DEFAULT_MAX_TOKENS;
    this.#attempts = Math.max(1, o.attempts ?? ATTEMPTS);
    this.#midStreamTries = Math.max(1, o.midStreamTries ?? ATTEMPTS);
    this.#sleep = o.sleep ?? abortableSleep;
  }

  async generate(
    messages: ChatMessage[],
    tools: unknown[],
    opts: GenerateOptions = {},
  ): Promise<AssistantTurn> {
    const origins = new WeakMap<object, Culprit>();
    const { system, messages: wire } = toAnthropic(
      messages,
      origins,
      acceptsTtl(this.model),
    );
    const body = JSON.stringify(requestBody(this.model, system, wire, tools, this.#maxTokens));
    const once = async () => {
      let streaming = false;
      try {
        const res = await this.#send(body, opts);
        streaming = true;
        const msg = await assembleMessage(sseEvents(res.body!), opts.onEvent);
        // An aborted body can end QUIETLY; a half-answer must not become the turn.
        opts.signal?.throwIfAborted();
        return msg;
      } catch (e) {
        if (opts.signal?.aborted) throw opts.signal.reason ?? e;
        const rejected = anthropicRejection(e, wire, origins, messages);
        if (rejected) throw rejected;
        if (e instanceof AnthropicError) {
          const s = statusOf(e);
          if (s === 401 || s === 403) throw authError(e, this.#key !== undefined);
          if (streaming && midStreamTransient(e)) throw new MidStreamError("anthropic", e);
          throw new Error(`anthropic: ${s ?? "error"} ${e.type}: ${e.message}`, { cause: e });
        }
        if (streaming && midStreamTransient(e)) throw new MidStreamError("anthropic", e);
        throw e;
      }
    };
    const out = await withMidStreamRetry(once, {
      label: "anthropic",
      signal: opts.signal,
      tries: this.#midStreamTries,
      onRestart: opts.onRestart,
    });
    return parseMessage(out, this.#maxTokens);
  }

  /**
   * One POST, retried until a 200 arrives: what the SDK's retry strategy is for Bedrock, done here because
   * there is no SDK. 408/409/429/5xx/529 and a network failure are retried — `ATTEMPTS` requests in all,
   * `backoffMs` between them (announced on stderr), or exactly the response's `retry-after` when it names
   * one, capped at `RETRY_AFTER_MAX_MS` (60 s). `x-should-retry` overrides the status rule, as in the official client.
   * Every request is a new one to the stall watchdog (`onRestart`). A 200 hands its body back unread:
   * from there a failure is MID-STREAM and `withMidStreamRetry`'s.
   */
  async #send(body: string, opts: GenerateOptions): Promise<Response> {
    const headers: Record<string, string> = {
      "content-type": "application/json",
      accept: "text/event-stream",
      "anthropic-version": ANTHROPIC_VERSION,
      "anthropic-beta": TOOL_STREAMING_BETA,
      ...(this.#key ? { "x-api-key": this.#key } : {}),
    };
    for (let attempt = 0;; attempt++) {
      opts.signal?.throwIfAborted();
      let res: Response;
      try {
        opts.onWire?.();
        res = await fetch(this.url, { method: "POST", headers, body, signal: opts.signal });
      } catch (e) {
        if (opts.signal?.aborted) throw opts.signal.reason ?? e;
        const said = e instanceof Error ? e.message : String(e);
        if (attempt + 1 >= this.#attempts) {
          throw new Error(`anthropic: could not reach ${this.url}: ${said}`, { cause: e });
        }
        const why = "network: " + said.slice(0, 80);
        await this.#sleep(backoffMs(attempt, `anthropic (${why})`), opts.signal);
        opts.onRestart?.();
        continue;
      }
      if (res.ok && res.body) return res;
      const err = res.ok
        ? new AnthropicError("http_error", "a 200 response with no body", res.status)
        : await httpError(res);
      if (!(err.shouldRetry ?? transientStatus(res.status)) || attempt + 1 >= this.#attempts) {
        throw err;
      }
      const why = `HTTP ${res.status} ${err.type}`;
      await this.#sleep(backoffMs(attempt, `anthropic (${why})`, err.retryAfter), opts.signal);
      opts.onRestart?.();
    }
  }
}
