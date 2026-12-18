// AWS Bedrock provider, via the SDK's Converse API.
//
// What this file still owns is the MAPPING — loom's transcript to Converse blocks, where the cache
// points go, and reading a turn back. No library knows that shape. What it no longer owns is the
// transport: the URL, the SigV4 signature, the retry policy and the JSON parse are
// `BedrockRuntimeClient`'s, which deleted `sigv4.ts` outright.
//
// Verified live against us.anthropic.claude-opus-4-5 in us-west-2, driving a full W4
// rollout: async execs, parallel named repls, a code worker handoff, and vision.
import {
  BedrockRuntimeClient,
  ConverseCommand,
  ConverseStreamCommand,
} from "@aws-sdk/client-bedrock-runtime";
import { BEDROCK_DEFAULT_MAX_TOKENS } from "./bedrock_limits.ts";
import { BEDROCK_LIMITS } from "./attachment_limits.ts";
import { capAttachments, staleReasoning } from "./attachment_cap.ts";
import { metaLine } from "./tool_meta.ts";
import { oldest, parseToolInput } from "./shared.ts";
import {
  acceptsCachePoints,
  acceptsTtl,
  cachePositions,
  cacheTtls,
  lastAssistantIndex,
  stableEnd,
  ttlField,
} from "./cache_points.ts";
// Re-exported: its tests import it from here, and it was born here.
export { cachePositions };
import { decodeBase64 } from "@std/encoding/base64";
import type { AssistantTurn, ChatMessage, GenerateOptions, Provider } from "./types.ts";
import { awsCredentials, type AwsTarget, resolveRegion } from "./aws_creds.ts";
import { ConfiguredRetryStrategy } from "@smithy/util-retry";
import { NodeHttpHandler } from "@smithy/node-http-handler";
import {
  allAttachments,
  attachmentCulprits,
  ContentRefusal,
  type Culprit,
  isInvalidStatus,
  pairToolCalls,
  ProviderRejection,
  staleSignature,
  wirePath,
} from "./rejection.ts";
import {
  ATTEMPTS,
  backoffMs,
  isDeadHttp2Stream,
  MidStreamError,
  nonStreamTurnMs,
  ReasoningOnlyTurn,
  SILENCE_MS,
  StreamTruncatedError,
  withMidStreamRetry,
  withPreWireDeadline,
} from "./retry.ts";

/**
 * `ConfiguredRetryStrategy`, plus the one classification Smithy gets wrong for us.
 *
 * A dead H2 stream (`isDeadHttp2Stream`) arrives classified `CLIENT_ERROR`, because the transport
 * threw a bare `Error` with nothing to key on — so the SDK gives up immediately and a GOAWAY costs a
 * whole turn. Re-labelling it `TRANSIENT` before the base class decides puts it back under the
 * ordinary retry budget: same ten attempts, same backoff, same "retrying in 2.3s" line.
 *
 * Done by SUBCLASSING rather than by a custom `retryDecider`, because `refreshRetryTokenForRetry` is
 * where the decision is actually made (`StandardRetryStrategy`) and `errorType` is a plain field on
 * the argument — so the override is three lines and inherits every other rule, including the retry
 * token capacity that stops a retry storm. A `retryDecider` is the pre-SRA hook and is deprecated in
 * this version. That capacity is per client and cannot be configured off; why it cannot end a turn early
 * (a throttle the ladder gave up on gets a new client, so a new bucket) is under `TURN_RETRIES`.
 */
class H2AwareRetryStrategy extends ConfiguredRetryStrategy {
  /**
   * What the attempt about to be retried FAILED WITH (`retryFailureLabel`), read by the backoff line.
   * Set here, synchronously, because the base class computes the delay inside the call below: the
   * retry line used to say only "bedrock failed", and the apex 503s of 2026-09-28 were retried ten
   * times a turn with nothing on screen to say it was the service refusing.
   */
  lastFailure = "";
  override refreshRetryTokenForRetry(
    token: Parameters<ConfiguredRetryStrategy["refreshRetryTokenForRetry"]>[0],
    errorInfo: Parameters<ConfiguredRetryStrategy["refreshRetryTokenForRetry"]>[1],
  ) {
    if (errorInfo.errorType === "CLIENT_ERROR" && isDeadHttp2Stream(errorInfo.error)) {
      errorInfo = { ...errorInfo, errorType: "TRANSIENT" };
    }
    this.lastFailure = retryFailureLabel(errorInfo.error);
    return super.refreshRetryTokenForRetry(token, errorInfo);
  }
}

/** `ServiceUnavailableException, HTTP 503` — an error's name (when it has a real one) and its HTTP status. */
function retryFailureLabel(e: unknown): string {
  const err = e as { name?: string; $metadata?: { httpStatusCode?: number } } | undefined;
  const name = err?.name && err.name !== "Error" ? err.name : "";
  const status = err?.$metadata?.httpStatusCode;
  return [name, status ? `HTTP ${status}` : ""].filter(Boolean).join(", ");
}

/**
 * The PRE-WIRE PROBE: where loom learns that a request actually reached the wire.
 *
 * The stall watchdog (`FIRST_EVENT_MS`) bounds the call as a whole, at minutes. Nothing bounded the stages BEFORE the wire as tightly — credential
 * resolution, region resolution, signing — which is where a 34-minute wedge with no socket and no CPU
 * spent its time (`retry.ts`, `PREWIRE_MS`). This middleware is the instrument that makes that stage
 * measurable: it runs immediately before the request is handed to the HTTP handler and reports the
 * moment, so `withPreWireDeadline` can bound the interval from call start to here and nothing else.
 *
 * **WHY `deserialize` AT `low` PRIORITY**, read from `@smithy/types`'s own `Step` documentation and
 * then MEASURED, because the reasoning from the documentation alone gets the answer wrong. The stack
 * runs initialize -> serialize -> build -> finalizeRequest -> deserialize -> the HTTP handler, so the
 * innermost `deserialize` entry is the last thing that happens before the socket. `low` is what puts
 * it innermost within the step: entries run high -> normal -> low and the first is outermost, so `low`
 * sits closest to the handler, below the deserializer itself.
 *
 * The measurement, with a `credential_process` that never exits (probes attached at every step at
 * once, and the client wedged): `initialize` and `serialize` BOTH RAN, at 3ms — `build`,
 * `finalizeRequest` and `deserialize` never ran at all. So credential resolution completes at the END
 * of the serialize step in this SDK, not at signing time: endpoint resolution awaits the identity for
 * account-id routing, long before `httpSigningMiddleware` (`step: "finalizeRequest"`, `relation:
 * "after"`, `toMiddleware: "retryMiddleware"`) would ask for it. A probe at `initialize` — which is
 * also the step `add()` DEFAULTS to if you forget to name one — or at `serialize` would therefore
 * report "reached the wire" with the wedge still ahead of it, blind to the exact failure this exists
 * for; both mutants are caught by the hung-`credential_process` case in `prewire_stall_test.ts`.
 * `build` and `finalizeRequest` would catch a credential wedge and are indistinguishable from this
 * position for it, but they sit at or before SIGNING, which is the other stage being bounded. Last is
 * the only placement that covers every stage, so last is where it goes.
 *
 * Verified live, not by reading: instrumented against claude-haiku-4-5 in us-west-2, the callback fires
 * 0.4-1.6 ms into a warm call and 1001-1078 ms into a cold one whose profile uses `credential_process`.
 * Those are the numbers `PREWIRE_MS` is argued from.
 */
const PRE_WIRE_PROBE = { step: "deserialize", priority: "low", name: "loomPreWireProbe" } as const;

/** The probe itself. `any` because the SDK's middleware types live in `@smithy/types`, which is a
 * transitive dependency and not in loom's import map — and structurally all this needs is "call the
 * callback, then delegate", which no amount of typing would make clearer. It must be transparent:
 * it never touches `args`, never awaits, and returns `next(args)` directly, so a probe cannot change
 * what is sent or add a microtask to the healthy path. */
// deno-lint-ignore no-explicit-any
function preWireProbe(reachedWire: () => void): any {
  // deno-lint-ignore no-explicit-any
  return (next: any) => (args: any) => {
    reachedWire();
    return next(args);
  };
}

/**
 * Where loom learns that a STREAM STARTED: the HTTP handler returned a 200 response. From that moment a
 * failure is MID-STREAM — the SDK's retry strategy has already accepted the response, so a throttle, a
 * model error or a reset from here on is loom's to retry (`withMidStreamRetry`). Not the resolution of
 * `send()`: measured, an HTTP/2 RST right after the first frames rejects `send()` itself, with the
 * response already begun. Not any response either: a 429 or a 503 is a response too, and the SDK has
 * already spent its ten attempts on it — retrying it again here would be a hundred.
 *
 * A separate middleware from `preWireProbe`, which must stay transparent and add no microtask; this one
 * observes the handler's RESULT, so it has to wait for it.
 */
const STREAM_START_PROBE = {
  step: "deserialize",
  priority: "low",
  name: "loomStreamStartProbe",
} as const;

// deno-lint-ignore no-explicit-any
function streamStartProbe(started: () => void, refused?: (why: string) => void): any {
  // deno-lint-ignore no-explicit-any
  return (next: any) => async (args: any) => {
    // deno-lint-ignore no-explicit-any
    let out: any;
    try {
      out = await next(args);
    } catch (e) {
      // A transport failure under THIS attempt (a reset, a dead h2 stream). The SDK may retry it; the
      // deadline should still be able to name it. An abort is ours, not the service's.
      // deno-lint-ignore no-explicit-any
      const err = e as any;
      if (err?.name !== "AbortError") refused?.(String(err?.code ?? err?.name ?? "error"));
      throw e;
    }
    const status = out?.response?.statusCode;
    if (status === 200) started();
    // BELOW the deserializer, so this sees the raw response: the modelled exception's name is the
    // `x-amzn-errortype` header (`ServiceUnavailableException:http://internal.amazon.com/...`), the same
    // header the deserializer reads. Every attempt the SDK retries passes through here, one call each.
    else if (typeof status === "number") {
      const h = out.response.headers ?? {};
      const type = String(h["x-amzn-errortype"] ?? h["X-Amzn-Errortype"] ?? "").split(":")[0];
      refused?.((type || "an error") + ", HTTP " + status);
    }
    return out;
  };
}

// deno-lint-ignore no-explicit-any
type Block = Record<string, any>;

/**
 * Our ContentBlock[] -> Converse content blocks. A user message is NOT always a plain
 * string: an `output` message (an exec's own output) and a handoff both arrive as a
 * block array, possibly with an image in it. Sending `{text: [\u2026]}` for one of those
 * is what a bare `400 {}` from Converse looks like.
 *
 * **Image bytes are DECODED here, and that is the one real API difference the SDK brought.** Over raw
 * HTTP, `source.bytes` is the base64 string that Converse's JSON wants; the SDK takes the RAW bytes
 * and base64-encodes them itself, so handing it the string double-encodes and the model answers
 * `ValidationException: Could not process image`. Measured both ways against a real PNG on
 * claude-haiku-4-5 — the string form failed, the `Uint8Array` form came back "License plate."
 */
/**
 * Bedrock's rule for a message with a document in it: "If you include a ContentBlock with a document field
 * in the array, you must also include a ContentBlock with a text field" (API reference, `Message`). A
 * document sent with no words — a PDF pasted and sent alone — would be rejected, and rejected again on every
 * later request once it is in the transcript. So the request (never the transcript) gets a text block that
 * names the document, exactly what the page and the terminal draw for it: `(pdf)`.
 */
export function withTextForDocuments(blocks: Block[]): Block[] {
  const docs = blocks.filter((b) => "document" in b) as { document: { format?: string } }[];
  if (!docs.length || blocks.some((b) => typeof b.text === "string" && b.text.trim())) {
    return blocks;
  }
  return [
    { text: docs.map((d) => `(${d.document.format ?? "document"})`).join(" ") },
    ...blocks.filter((b) => !(typeof b.text === "string")),
  ];
}

/**
 * The two blank-text rules, enforced where the wire format is known. Both measured live against
 * us.anthropic.claude-haiku-4-5 on 2026-09-25, and both are UNRECOVERABLE once the message is in the
 * transcript, because every later request re-sends it:
 *
 *     a text block that is ""        "The text field in the ContentBlock object at messages.0.content.1
 *                                     is blank" — Bedrock, even beside other text
 *     a message whose only content    "text content blocks must contain non-whitespace text" — Anthropic,
 *     is whitespace text              for a user message and for an assistant turn with no tool call
 *
 * Reachable today: `workers.<child>.stdin("")` queues an input whose text is "" (`bridge.ts` -> `send`),
 * and a model turn of "\n" with no tool call is stored as it came. A whitespace block BESIDE real
 * content is accepted (measured), so it is left alone, and so is an assistant turn whose only other
 * content is a tool call. What is left with nothing to say gets a placeholder that says so, rather than
 * being dropped: dropping a message would silently change what the model is told happened.
 */
function nonBlank(blocks: Block[], role: "user" | "assistant"): Block[] {
  const kept = blocks.filter((b) => !(typeof b.text === "string" && b.text === ""));
  const says = kept.some((b) => typeof b.text !== "string" || b.text.trim());
  if (says) return kept;
  return [{ text: role === "user" ? "(empty message)" : "(no text)" }];
}

function toBlocks(content: unknown): Block[] {
  if (typeof content === "string") return [{ text: content }];
  return (content as Block[] ?? []).map((b) => {
    if (b.type === "image") {
      return {
        image: {
          format: b.media_type.split("/")[1],
          source: { bytes: decodeBase64(b.data) },
        },
      };
    }
    // **A DOCUMENT is its own block type, not an image.** Converse accepts
    // pdf/csv/doc/docx/xls/xlsx/html/txt/md here, and a PDF sent as `image/png` instead is what produced
    // `Could not process image` in a real session (2026-09-18) — the model was right and we were lying
    // about the bytes.
    //
    // `name` is REQUIRED and must be non-empty. It also may not contain characters Bedrock rejects, so
    // the block carries a name the caller already sanitised rather than a raw path.
    if (b.type === "document") {
      return {
        document: {
          format: b.format,
          // SANITISED HERE TOO, not only where the block is built. Defence in depth, and the reason is that
          // a bad name is UNRECOVERABLE once it exists: the block lives in the transcript, every later
          // request re-sends the whole history, so one rejected name wedges the conversation permanently.
          // Measured 2026-09-21 — a sub-agent hit it on turn 3 and then failed identically on every
          // following turn, including the one carrying the instruction meant to rescue it. No prompt can
          // fix a poisoned history.
          //
          // Three ways a name can arrive bad even with the builder correct: a session FILE written by an
          // older loom and resumed, a running process holding an older module (which is exactly how the
          // measurement above happened — the fix was on disk and inert), and any future caller that builds
          // a block without going through `repl.ts`. This provider is the one place that knows Bedrock's
          // rule, so it is the right place to enforce it.
          name: bedrockDocumentName(b.name),
          source: { bytes: decodeBase64(b.data) },
        },
      };
    }
    return { text: b.text };
  });
}

/**
 * Bedrock's document-name rule, enforced at SEND time.
 *
 * Quoted from the `ValidationException` this exists to prevent: *"The document file name can only contain
 * alphanumeric characters, whitespace characters, hyphens, parentheses, and square brackets. The name can't
 * contain more than one consecutive whitespace character."*
 *
 * Deliberately duplicated from `documentName` in `blocks.ts` rather than imported. A provider importing
 * from the block-building layer would invert the dependency — and the two exist for different reasons: that one keeps a
 * name readable when the block is built, this one guarantees the request is VALID however the block got here.
 * The test asserts they agree.
 */
export function bedrockDocumentName(name: string): string {
  const cleaned = name
    .replace(/[^A-Za-z0-9\s()\[\]-]/g, "-")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned || "document";
}

/**
 * loom transcript -> Bedrock Converse {system, messages}.
 *
 * `origins`, when given, is filled with where each wire message and block CAME FROM in `transcript` —
 * the only way back from a refusal that names `messages.4.content.1` to a transcript block, because
 * the fold is not one-to-one: the system message leaves the list, a run of tool results becomes one
 * message, a document may gain a text block in front of it. Keyed by object identity, so it adds
 * nothing to the request itself. A block with no entry (a placeholder, a synthesised result) came from
 * nowhere in the transcript, and a refusal naming it cannot be repaired by quarantine.
 *
 * Tool calls and results are PAIRED first (`pairToolCalls`), because Converse refuses an unanswered
 * call or an unasked result and the transcript can hold either.
 *
 * ATTACHMENTS ARE CAPPED FIRST OF ALL (`capAttachments`), because Converse counts documents per REQUEST
 * and a request re-sends the whole transcript: measured 2026-09-25, six documents spread over four
 * messages is refused exactly as six in one message is, and every later request repeats it. The oldest
 * over the cap become a text note here, in the REQUEST only — the transcript keeps them, so nothing is
 * destroyed, and the note tells the model what it can no longer see. Indices are preserved, so `origins`
 * still maps a refusal back to a transcript block.
 */
export function toConverse(
  transcript: ChatMessage[],
  origins?: WeakMap<object, Culprit>,
  /** Give the points lifetimes (`cacheTtls`): only for a model that takes `ttl` (`acceptsTtl`). */
  long = false,
  /** Put the prompt-cache points in at all: only for a model that takes them (`acceptsCachePoints`).
   * Not a switch — the provider passes what the MODEL supports; without them the request is what
   * `--no-cache` sent before round-2 D3. */
  points = true,
): { system: Block[]; messages: Block[] } {
  const system: Block[] = [];
  const out: Block[] = [];
  const paired = pairToolCalls(capAttachments(transcript, BEDROCK_LIMITS).messages);
  const messages = paired.messages;
  // A turn generated before the cap moved the prefix keeps its reasoning in the TRANSCRIPT and not in this
  // request: a signature is bound to the content before it, and Bedrock refuses the whole request otherwise.
  const stale = staleReasoning(transcript, BEDROCK_LIMITS);
  const note = (o: object, c: Culprit | undefined) => {
    if (origins && c && c.index >= 0) origins.set(o, c);
  };
  /** Where block `j` of wire-side message `i` came from: that transcript block, when it still is one. */
  const blockOrigin = (i: number, j: number): Culprit => {
    const at = paired.origin[i];
    const whole = paired.rewritten.has(i) || typeof messages[i].content === "string";
    return whole ? { index: at } : { index: at, block: j };
  };
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    if (m.role === "system") {
      system.push({ text: m.content });
    } else if (m.role === "user") {
      const blocks = toBlocks(m.content);
      blocks.forEach((b, j) => note(b, blockOrigin(i, j)));
      const msg = {
        role: "user",
        content: nonBlank(withTextForDocuments(blocks), "user"),
      };
      note(msg, { index: paired.origin[i] });
      out.push(msg);
    } else if (m.role === "tool") {
      // EVERY toolResult for one assistant turn must sit in ONE user message. A run of
      // `tool` messages is exactly what parallel tool calls produce — two repls in a
      // turn, say — and splitting them earns
      // "Expected toolResult blocks at messages.N.content for the following Ids: ...".
      const results: Block[] = [];
      const from: number[] = [];
      while (i < messages.length && messages[i].role === "tool") {
        const t = messages[i];
        const inner = toBlocks(t.content);
        inner.forEach((b, j) => note(b, blockOrigin(i, j)));
        // The METADATA, as its own text block after the value's blocks (`./tool_meta.ts`). Opening with a
        // newline when a block precedes it, because Converse concatenates adjacent tool-result blocks with
        // no separator before the model sees them (measured there) — so the block boundary alone would
        // glue `...}` to `[meta] {` again. Not noted in `origins`: it is not a transcript block, and a
        // refusal naming it has nothing to quarantine. A `{json}` block was measured too and reaches the
        // model as bare JSON glued to the value, so it would have been structure the model never sees.
        const line = metaLine(t.meta);
        if (line) inner.push({ text: (inner.length ? "\n" : "") + line });
        const block = { toolResult: { toolUseId: t.tool_call_id, content: inner } };
        note(block, { index: paired.origin[i] });
        results.push(block);
        from.push(paired.origin[i]);
        i++;
      }
      i--; // the for-loop increment consumes the non-tool message we stopped on
      const msg = { role: "user", content: results };
      // The merged message names ONE transcript message only when it holds one result.
      if (from.length === 1) note(msg, { index: from[0] });
      out.push(msg);
    } else if (m.role === "assistant") {
      const content: Block[] = [];
      // FIRST, before the text: Anthropic requires the thinking block to lead the turn it belongs to,
      // and requires the signature back with it across tool-use turns. See `AssistantTurn.reasoning`.
      // Sent back whenever we HAVE one, text or signature. The signature is the encrypted thinking: the
      // server decodes it, so returning it lets the model build on what it already worked out instead of
      // re-deriving it every turn. Dropping it is why loom spent 506 hidden tokens per turn against
      // claude-code's 139 — cc preserves the signature on every thinking block (171 of 171 in its traces).
      const at = paired.origin[i];
      if ((m.reasoning?.text || m.reasoning?.signature) && !stale.has(i)) {
        content.push({
          reasoningContent: {
            reasoningText: {
              text: m.reasoning.text ?? "",
              ...(m.reasoning.signature ? { signature: m.reasoning.signature } : {}),
            },
          },
        });
        note(content[content.length - 1], { index: at, part: "reasoning" });
      }
      if (m.content) {
        content.push({ text: m.content });
        note(content[content.length - 1], { index: at, part: "text" });
      }
      // The transcript stores tool calls in OpenAI shape: {id, function:{name,
      // arguments}} where arguments is a JSON *string*. Bedrock wants a name and an
      // object, so unwrap both (and tolerate an already-flat shape).
      for (const c of m.tool_calls ?? []) {
        const name = c.function?.name ?? c.name;
        const raw = c.function?.arguments ?? c.arguments ?? {};
        let input = raw;
        if (typeof raw === "string") {
          try {
            input = JSON.parse(raw || "{}");
          } catch {
            // NOT the case `openai.ts` `parseCompletion` answers: this is the REPLAY fold, so nothing read
            // here is ever executed, and a Converse `toolUse.input` must be an OBJECT — the alternative to
            // `{}` is dropping the block, which orphans its `toolResult` and is refused. A transcript
            // written by this version cannot hold a truncated string anyway: such a call is answered as it
            // arrives (`types.ts` `ToolCall.unparsed`) and stored as `{}`.
            input = {};
          }
        }
        content.push({ toolUse: { toolUseId: c.id, name, input } });
        note(content[content.length - 1], { index: at, toolCallId: c.id });
      }
      const msg = { role: "assistant", content: nonBlank(content, "assistant") };
      note(msg, { index: at });
      out.push(msg);
    }
  }
  // The prompt cache, ALWAYS where the model has one (no switch: round-2 D3; `acceptsCachePoints`
  // gates it, as every other model REFUSES a request carrying points). After the system prompt first:
  // it is identical on every turn of every worker, so this point is the one that never has to be rewritten.
  if (!points) return { system, messages: out };
  if (system.length) {
    system.push({ cachePoint: { type: "default", ...ttlField(long ? "1h" : undefined) } });
  }
  const ttls = cacheTtls(
    cachePositions(out.length, lastAssistantIndex(out), 8, stableEnd(out, BEDROCK_LIMITS)),
    out.length,
    long,
  );
  for (const [i, ttl] of ttls) {
    const content = out[i].content as Block[] | undefined;
    // A cache point must follow real content; a message whose blocks are empty cannot carry
    // one, and Converse rejects the request rather than ignoring it.
    if (content?.length) content.push({ cachePoint: { type: "default", ...ttlField(ttl) } });
  }
  return { system, messages: out };
}

/** The 1-hour part of a write, from Converse's `cacheDetails` (`[{ttl: "1h", inputTokens: 12183}]`,
 * measured on Opus 5.5; an entry per TTL written). 0 when there is none. */
// deno-lint-ignore no-explicit-any -- the service's usage record, read by key.
function hour(details: any): number {
  if (!Array.isArray(details)) return 0;
  return details.reduce((n, d) => n + (d?.ttl === "1h" ? Number(d.inputTokens) || 0 : 0), 0);
}

export class BedrockProvider implements Provider {
  /** Bedrock refuses an image past 3.75 MB or 8000 px a side (`./attachment_limits.ts`). */
  readonly attachmentLimits = BEDROCK_LIMITS;
  // No `temperature`: newer models (opus-4-8 and friends) reject it outright with "`temperature` is
  // deprecated for this model". It was an opt-in parameter that no caller ever set, so it is not sent.
  /** Room for the model's REASONING as well as its answer — see `bedrock_limits.ts`, its one copy. */
  static readonly DEFAULT_MAX_TOKENS = BEDROCK_DEFAULT_MAX_TOKENS;

  constructor(
    private modelId: string,
    private maxTokens: number = BedrockProvider.DEFAULT_MAX_TOKENS,
    /**
     * The pre-wire bound for this provider. Undefined means the shipped one — `withPreWireDeadline`'s
     * own default, `PREWIRE_MS` — so there is still exactly ONE copy of the number and this adds no
     * second default to drift from it.
     *
     * A TEST SEAM, like `mountMcpServer`'s `handshakeMs` and `Rollout`'s `replMaxWaitMs`, and for the
     * identical reason: an honest test of this deadline otherwise costs `PREWIRE_MS` of wall clock
     * twice over — 21s of the suite, measured — and a test that shortens the bound is still testing the
     * real path, because the wedge, the real credential chain, the real signing and the real client are
     * all unchanged. What it must NOT do is become a flag: no deployment wants a different number.
     */
    private preWireMs?: number,
    /** How many requests a stream that keeps failing mid-answer gets, in all. Undefined is `ATTEMPTS`,
     * the SDK's own budget (`withMidStreamRetry`). A TEST SEAM, for `preWireMs`'s reason. */
    private midStreamTries?: number,
    /**
     * Start non-streamed (`false`) instead of discovering it.
     *
     * NOT a tuning flag — the distinction this file's other options are careful about. It exists because
     * a deployment can be UNABLE to stream: `bedrock:InvokeModelWithResponseStream` is a separate IAM
     * action from `bedrock:InvokeModel`, and a role holding only the latter (measured 2026-09-29: a
     * credential helper whose role held only `InvokeModel`) cannot stream at all. The default path still
     * skip the refused round trip, and lets a test pick the path without faking a 403.
     */
    stream: boolean = true,
    /**
     * WHERE to point, for a caller that knows (`AwsTarget`). Default `{}` is the process's own answer, so
     * `factory.ts` and every existing call site are unchanged.
     *
     * NOT a test seam, unlike `preWireMs` and `midStreamTries` above it — it is the seam `OpenAIProvider`
     * has had all along as `baseUrl`, and its absence here is why Bedrock tests had to swap process
     * environment. A deployment reason to set it: one process serving agents in two regions or two
     * accounts, which sub-agents and the compactor make a real shape rather than a hypothetical.
     */
    private aws: AwsTarget = {},
  ) {
    this.#streams = stream;
  }

  /**
   * The client, built once and reused.
   *
   * Lazily, because constructing it resolves the region from `~/.aws/config` and a provider is
   * constructed in tests that never call it. Reused rather than per-request, because the credential
   * provider's memoisation lives on it — a fresh client per turn would re-walk the chain (and, for an
   * SSO profile, re-read the token cache) on every single call.
   *
   * The retry policy is the SDK's, driven by loom's numbers. `ConfiguredRetryStrategy` takes a delay
   * function, which is what keeps the one thing a bare `maxAttempts` would have cost: the **"retrying
   * in 2.3s" line on stderr**, without which a long rollout riding out a rate limit looks identical to
   * one that has hung. Verified that the hook fires (3 attempts produce 2 delays).
   *
   * NO `requestTimeout`, which until 2026-09-25 was `STALL_MS` (90 s) and was this provider's dead-
   * connection detector. The answer STREAMS now, and a dead connection is SILENCE, which the stall
   * watchdog in `withTurnDeadline` sees on every event (`SILENCE_MS`, 30 s); a second, SDK-level idle
   * timer beside it would only be a second number to keep in step.
   */
  #client?: BedrockRuntimeClient;
  async #bedrock(): Promise<BedrockRuntimeClient> {
    if (this.#client) return this.#client;
    // The retry line names what failed (`lastFailure`), so the delay callback reads the strategy it belongs to.
    const strategy: H2AwareRetryStrategy = new H2AwareRetryStrategy(
      ATTEMPTS,
      (i: number) =>
        backoffMs(i, "bedrock" + (strategy.lastFailure ? ` (${strategy.lastFailure})` : "")),
    );
    // Each field: what the caller gave, else what the process says. `resolveRegion()` is not even
    // CALLED when a region was given — it reads `~/.aws/config`, and a caller that knows its region
    // should not pay a file read, nor be affected by a profile it is not using.
    return this.#client = new BedrockRuntimeClient({
      region: this.aws.region ?? await resolveRegion(),
      credentials: this.aws.credentials ?? awsCredentials(),
      // Omitted rather than passed as undefined: the SDK treats a present `endpoint` key as an override
      // and resolves the regional one only when the key is absent.
      ...(this.aws.endpoint === undefined ? {} : { endpoint: this.aws.endpoint }),
      // HTTP/2 UNLESS THE SPEC ASKED FOR 1.1 (owner's decision, 2026-11-28). `BedrockRuntimeClient`'s own
      // `runtimeConfig` is `requestHandler: NodeHttp2Handler.create({ disableConcurrentStreams: true })`
      // — HTTP/2, because the bidirectional-streaming API needs it — and that is what a custom endpoint
      // gets too: a VPC endpoint, a gateway in front of the service, and every stub of the service speak
      // it. loom passes no handler, so the SDK's H2 default stands.
      //
      // `NodeHttpHandler` (HTTP/1.1) ONLY when `aws.http1` is set, which ONE thing sets: the `#http=1.1`
      // fragment on a spec's `@URL` (`factory.ts` `splitModelSpec`). An endpoint that speaks 1.1 only
      // refuses the H2 preface — measured 2026-11-27 against a plain `node:http` stub, 15 ms, request
      // never arrives — so that endpoint is the one case that needs the older transport, and it says so.
      //
      // THE FAILURE NAMES THE FIX (`httpProtocolError` below): a 1.1-only endpoint reached without the
      // fragment fails with a sentence saying to write `bedrock:MODEL@URL#http=1.1`. That sentence is
      // what makes H2-by-default safe to be the default. `bedrock_http1_endpoint_test.ts` pins all three.
      ...(this.aws.http1 ? { requestHandler: new NodeHttpHandler() } : {}),
      retryStrategy: strategy,
    });
  }

  /**
   * The client the next call will use, built if it is not there yet — the same object `#bedrock()`
   * returns, exposed so a caller (or a test) can inspect the transport it was built with, which is
   * otherwise a private fact: `bedrock_http1_endpoint_test.ts` reads `config.requestHandler` off it to
   * pin that a bare endpoint keeps the SDK's H2 default, `#http=1.1` gets `NodeHttpHandler`, and a
   * provider with no endpoint at all is untouched.
   *
   * Building it is what `#bedrock()` already does lazily, so this costs a client construction at most
   * (measured 1.3 ms) and nothing when one exists.
   */
  bedrockClient(): Promise<BedrockRuntimeClient> {
    return this.#bedrock();
  }

  /**
   * Throw the client away, so the NEXT call builds a fresh one.
   *
   * **This is what makes `withTurnDeadline`'s retry mean anything.** That retry is justified by "a
   * fresh attempt re-resolves credentials", and while this client was memoised for the whole process
   * the claim was false: the retry re-entered the SAME credential resolution, which is the thing that
   * was wedged. With this, a fired deadline drops the client, the retry constructs a new
   * `BedrockRuntimeClient`, and the credential chain runs again from the start — a new
   * `credential_process` child instead of a wait on the hung one (`retry.ts`, `PREWIRE_MS`).
   *
   * DROP ON FAILURE, NOT NEVER-CACHE. The memoisation above exists for a measured reason — an SSO
   * profile re-reads its token cache on every resolution — so the healthy path must keep it. This is
   * called only from the deadline path (`onDeadline` in `agent.ts`: a fired deadline, or a throttle round),
   * which is why it is a method rather than an expiry: nothing needs to guess when the cache went bad,
   * because the deadline firing IS the evidence that it did.
   *
   * Idempotent, and safe to call between turns: the next `#bedrock()` rebuilds lazily, so calling this
   * when nothing is in flight costs one client construction (measured at 1.3 ms) and nothing else.
   */
  discardClient(): void {
    const old = this.#client;
    this.#client = undefined;
    if (!old) return;
    // CLOSED, not just dropped: a dropped client keeps its HTTP/2 session (and its sockets) open until it
    // idles out, one per round of a throttled turn. But NOT WHILE ANOTHER REQUEST IS ON IT: one provider
    // serves every agent of a session on its spec (`rollout.ts` `#providerFor`, and a sub-agent that names
    // no provider shares its parent's), so the turn that ends a round is not the only one holding this
    // client — destroying it would kill a sibling's healthy stream. Closed now if idle, else by the last
    // request to settle (`#release`). A request whose send never settles keeps it open, as before.
    if ((this.#inFlight.get(old) ?? 0) === 0) old.destroy();
    else this.#retired.add(old);
  }

  /** Requests in flight on each client, so `discardClient` closes one only when nothing holds it. */
  #inFlight = new Map<BedrockRuntimeClient, number>();
  /** Clients already discarded, waiting for their last request to settle before they are closed. */
  #retired = new Set<BedrockRuntimeClient>();
  #hold(c: BedrockRuntimeClient): void {
    this.#inFlight.set(c, (this.#inFlight.get(c) ?? 0) + 1);
  }
  #release(c: BedrockRuntimeClient): void {
    const n = (this.#inFlight.get(c) ?? 1) - 1;
    if (n > 0) return void this.#inFlight.set(c, n);
    this.#inFlight.delete(c);
    if (this.#retired.delete(c)) c.destroy();
  }

  /**
   * Whether the next call will stream — and so whether it reports events at all (`Provider.streams`).
   *
   * Starts as whatever the constructor was given (default: stream), and latches to `false` for the rest
   * of the process the first time the service refuses `InvokeModelWithResponseStream`. Latches rather
   * than retries because the refusal is an IAM policy, not a transient: a role that lacks the action
   * lacks it on every turn, and re-probing would spend a wasted round trip and a confusing log line per
   * turn to learn the same thing.
   */
  #streams: boolean;
  get streams(): boolean {
    return this.#streams;
  }

  /**
   * Said ONCE per process, on the turn the fallback engages.
   *
   * It is a warning and not an info line because what follows is genuinely degraded: with no events
   * there is no `SILENCE_MS`, so a dead connection mid-answer is noticed at
   * `nonStreamTurnMs()` (8 min, or a larger `LOOM_FIRST_EVENT_MS`) instead of 30 s. Anyone reading a slow rollout's stderr needs to know that bound moved, and the one
   * action that restores it is naming the IAM action, so the line names it too.
   */
  #warnedNoStream = false;
  #warnFallback(why: string): void {
    if (this.#warnedNoStream) return;
    this.#warnedNoStream = true;
    console.error(
      `bedrock: streaming refused (${why}) — falling back to the non-streamed Converse for the rest of ` +
        `this process. The turn is IDENTICAL (assembleConverse builds exactly this body), but hang ` +
        `detection is weaker: no per-event silence bound, so a dead connection is noticed in ` +
        `${Math.round(nonStreamTurnMs() / 60_000)}m instead of ${
          Math.round(SILENCE_MS / 1000)
        }s. ` +
        `To restore it, grant this role bedrock:InvokeModelWithResponseStream.`,
    );
  }

  async generate(
    messages: ChatMessage[],
    tools: unknown[],
    opts: GenerateOptions = {},
  ): Promise<AssistantTurn> {
    const origins = new WeakMap<object, Culprit>();
    const { system, messages: conv } = toConverse(
      messages,
      origins,
      acceptsTtl(this.modelId),
      acceptsCachePoints(this.modelId),
    );
    // deno-lint-ignore no-explicit-any
    const body: Record<string, any> = { messages: conv };
    // maxTokens MUST be explicit. Converse defaults Anthropic models to 512, which a
    // code-mode agent blows through on any real answer — the turn comes back truncated,
    // and if the budget went on reasoning it comes back with no text block at all, which
    // reaches you as an agent that parked without saying anything.
    body.inferenceConfig = {
      maxTokens: this.maxTokens ?? BedrockProvider.DEFAULT_MAX_TOKENS,
    };
    if (system.length) body.system = system;
    if (tools?.length) {
      const specs = tools as { name: string; description?: string; parameters?: unknown }[];
      body.toolConfig = {
        tools: specs.map((t) => ({
          toolSpec: {
            name: t.name,
            description: t.description ?? "",
            inputSchema: { json: t.parameters ?? { type: "object", properties: {} } },
          },
        })),
      };
    }
    // What makes the stream TALK while the model works — without these, thinking and tool input are
    // both silent on the wire (`streamingFields`, measured in `retry.ts`).
    //
    // Set unconditionally, and STRIPPED by `#converseOnce` for a request that is not a stream. Putting
    // the one guard there rather than here is deliberate: this body is built before the transport is
    // finally known — a denied stream decides mid-call — so a check here would be right for a provider
    // told `stream: false` up front and wrong for one that discovers it, which is the case that matters.
    const fields = streamingFields(this.modelId);
    if (Object.keys(fields).length) body.additionalModelRequestFields = fields;
    // BOUNDED BEFORE THE WIRE, inside the stall watchdog. The two cover different stages of the same
    // call: the watchdog's first-event bound is minutes, and a pre-wire wedge is caught here in 10 s.
    // ONE request. `withMidStreamRetry` below sends it again when the stream fails MID-ANSWER in a way
    // the next request can fix — see `midStreamTransient`.
    const once = () =>
      withPreWireDeadline(async (signal, reachedWire) => {
        let streaming = false;
        // Hoisted out of the `try` for ONE reason: the stream-refused branch of the `catch` re-sends on
        // this same client. Reusing it there is deliberate — the refusal came from IAM, so the client,
        // its region and its credentials are all fine, and rebuilding would re-walk the chain to reach
        // the identical place (`#bedrock()` on why that resolution is worth keeping).
        let client: BedrockRuntimeClient | undefined;
        try {
          // INSIDE the bound deliberately: `#bedrock()` resolves the region (a `~/.aws/config` read) and
          // constructs the client, and both are pre-wire stages a wedge can sit in.
          client = await this.#bedrock();
          this.#hold(client);
          // ALREADY KNOWN not to stream — either told so, or refused on an earlier turn. Same client,
          // same body, same pre-wire probe; the only difference is the command and that no event is
          // reported, which is precisely what `Provider.streams` tells the caller's watchdog.
          if (!this.#streams) {
            return await this.#converseOnce(client, body, signal, reachedWire, opts);
          }
          const command = new ConverseStreamCommand({ modelId: this.modelId, ...body });
          // Attached to the COMMAND, not to the client. The probe answers "did THIS call reach the wire",
          // and the SDK gives every command its own stack (`Command.middlewareStack`) which it concatenates
          // with the client's — so a per-call callback needs no routing and no shared mutable state, and a
          // discarded client cannot take the instrumentation with it.
          command.middlewareStack.add(
            preWireProbe(() => {
              reachedWire();
              opts.onWire?.();
            }),
            PRE_WIRE_PROBE,
          );
          command.middlewareStack.add(
            streamStartProbe(() => streaming = true, opts.onRefused),
            STREAM_START_PROBE,
          );
          // `abortSignal` is the caller's interrupt, relayed through the pre-wire controller, and the SDK
          // surfaces it as `AbortError` rather than treating it as a transient failure — verified, because
          // retrying an interrupt would defeat Esc.
          const res = await client.send(command, { abortSignal: signal });
          // The same try: a refusal can arrive at stream START (the HTTP 400 above — measured, a blank
          // text block is refused that way, with the non-streamed call's exact message and status) or as
          // an exception EVENT mid-stream, which the SDK throws from the iterator.
          const assembled = await assembleConverse(res.stream ?? [], opts.onEvent);
          // AN ABORTED STREAM CAN END QUIETLY, and a half-answer must not become the turn. Found by the Esc
          // test: the iterator stopped without throwing, the half-assembled message was parsed, and an
          // interrupt came back as a successful turn carrying half a sentence.
          signal.throwIfAborted();
          return assembled;
        } catch (e) {
          // An interrupt is an interrupt, whatever the stream was doing when it landed.
          if (signal.aborted) throw signal.reason ?? e;
          // THE ONE ERROR THAT IS A CAPABILITY, NOT A FAILURE: this role may call `InvokeModel` but not
          // `InvokeModelWithResponseStream`. Retrying the stream cannot fix it and neither can a person
          // mid-rollout, but the non-streamed command is RIGHT THERE and returns the same body — so the
          // turn is salvaged here, in the same attempt, and every later turn skips the refused request.
          //
          // Checked BEFORE `converseRejection`: an AccessDenied names no content block, so that would
          // decline it and the turn would die as an unclassified error.
          // `client` is set whenever the send itself failed; a throw from `#bedrock()` before it cannot
          // be an AccessDenied from the service, so the guard costs nothing and keeps the type honest.
          if (client && streamActionDenied(e)) {
            this.#streams = false;
            this.#warnFallback(errMessage(e));
            return await this.#converseOnce(client, body, signal, reachedWire, opts);
          }
          // A refusal of the REQUEST leaves as a `ProviderRejection` naming its block, when one can be
          // named — at stream start or mid-stream. See `converseRejection`.
          const rejected = converseRejection(e, conv, origins, messages);
          if (rejected) throw rejected;
          // A PROTOCOL-LEVEL FAILURE NAMES THE SPELLING THAT FIXES IT, and it is checked BEFORE the
          // mid-stream retry: an endpoint that speaks HTTP/1.1 only will refuse the H2 preface on every
          // attempt, so re-sending it is ten attempts spent learning the same thing. See
          // `httpProtocolError`.
          const protocol = httpProtocolError(e, this.aws.http1 === true);
          if (protocol) throw protocol;
          if (streaming && midStreamTransient(e)) throw new MidStreamError("bedrock", e);
          throw e;
        } finally {
          if (client) this.#release(client);
        }
      }, { ms: this.preWireMs, label: "bedrock", signal: opts.signal });
    const out = await withMidStreamRetry(once, {
      label: "bedrock",
      signal: opts.signal,
      tries: this.midStreamTries,
      onRestart: opts.onRestart,
    });
    return parseTurn(out, this.maxTokens);
  }

  /**
   * The non-streamed send: one `ConverseCommand`, the body returned as-is.
   *
   * **No assembly, because there is nothing to assemble** — and that is the whole reason this path is
   * cheap rather than a second implementation. `assembleConverse` exists to rebuild EXACTLY this shape
   * out of events (`stream_differential_test.ts` asserts the two are equal, raw body included), so the
   * non-streamed body already is what the rest of the file expects: the same `parseTurn`, the same
   * `AssistantTurn`, no change visible to `AgentWorker` or the transcript.
   *
   * **`opts.onEvent` is deliberately never called.** Reporting a synthetic event would re-arm the
   * caller's watchdog to `SILENCE_MS` and claim liveness this transport cannot observe — a watchdog that
   * lies is worse than a loose one. Reporting none is what makes `withTurnDeadline`'s `ms` bound the
   * whole call, which is the honest shape, and `Provider.streams` is how the caller knows to widen it to
   * `nonStreamTurnMs()`.
   *
   * `onWire` still fires, via the same pre-wire probe: reaching the wire is a property of the request,
   * not of the response framing, so `PREWIRE_MS` keeps working unchanged.
   */
  async #converseOnce(
    client: BedrockRuntimeClient,
    // deno-lint-ignore no-explicit-any
    body: Record<string, any>,
    signal: AbortSignal,
    reachedWire: () => void,
    opts: GenerateOptions,
    // deno-lint-ignore no-explicit-any
  ): Promise<Record<string, any>> {
    // WITHOUT the streaming fields, whatever the caller built. They are the request's half of a bargain
    // about wire framing, and there is no stream here to frame: fine-grained tool streaming has nothing
    // to chunk, and `thinking.display: "summarized"` is worse than pointless — it changes what the model
    // RETURNS, giving Opus 5 summarised reasoning text where a plain `Converse` returns "", so leaving it
    // on would make the fallback turn differ from the body `parseTurn` is pinned against.
    //
    // Dropped onto a COPY. `withMidStreamRetry` can re-enter the streamed path with this same object,
    // and a fallback that quietly emptied the caller's body would sabotage that retry.
    const { additionalModelRequestFields: _stream, ...plain } = body;
    const command = new ConverseCommand({ modelId: this.modelId, ...plain });
    command.middlewareStack.add(
      preWireProbe(() => {
        reachedWire();
        opts.onWire?.();
      }),
      PRE_WIRE_PROBE,
    );
    const res = await client.send(command, { abortSignal: signal });
    // Same guard as the streamed path, for the same reason: an interrupt must not come back as a turn.
    signal.throwIfAborted();
    // `$metadata` is the SDK's, not the service's, and `parseTurn` does not want it — dropped here so
    // this returns the same keys `assembleConverse` does (`stream_differential_test.ts` drops it too).
    // deno-lint-ignore no-explicit-any
    const { $metadata: _m, ...rest } = res as any;
    return rest;
  }
}

/**
 * Is this the service saying "you may call `InvokeModel`, but not `InvokeModelWithResponseStream`"?
 *
 * Measured 2026-09-29 against a role holding exactly one of the two actions. The identifiers in the
 * error below are AWS's documented example account, not the one it was measured on:
 *
 *     AccessDeniedException: User: arn:aws:sts::123456789012:assumed-role/example-role/...
 *     is not authorized to perform: bedrock:InvokeModelWithResponseStream on resource:
 *     arn:aws:bedrock:us-west-2:...:inference-profile/us.anthropic.claude-opus-5-5 because no
 *     identity-based policy allows the bedrock:InvokeModelWithResponseStream action
 *
 * BOTH conditions are required, and the message text is the load-bearing one. An `AccessDeniedException`
 * alone is far too broad — a missing `InvokeModel`, a model not enabled in the account, a resource policy
 * on the inference profile all arrive the same way, and NONE of them is fixed by dropping to the
 * non-streamed command. Falling back on those would turn one clear error into two confusing ones.
 * Matching the ACTION NAME is what makes this specific, and the name appears because IAM always names
 * the denied action.
 *
 * The name is matched case-insensitively but not loosely: `InvokeModel` is a substring of
 * `InvokeModelWithResponseStream`, so a test for the shorter string would match the very error this must
 * NOT treat as a fallback signal.
 */
export function streamActionDenied(e: unknown): boolean {
  const name = (e as { name?: string })?.name;
  if (name !== "AccessDeniedException") return false;
  return /invokemodelwithresponsestream/i.test(errMessage(e));
}

/**
 * THE ONE SENTENCE THAT MAKES HTTP/2-BY-DEFAULT SAFE TO BE THE DEFAULT.
 *
 * A custom endpoint is reached over HTTP/2 unless its spec says `#http=1.1` (`bedrock.ts` `#bedrock()`).
 * That is right for a VPC endpoint, a gateway and the service itself, and wrong for a proxy that speaks
 * HTTP/1.1 only — which refuses the H2 preface, so every call fails before a request exists. Measured
 * 2026-11-27: `Protocol error: Parse Error: Expected HTTP/, RTSP/ or ICE/` in 15 ms, the stub receiving
 * nothing at all.
 *
 * The message a person gets must therefore SAY WHAT TO DO, or flipping the default turns a working proxy
 * into an unexplained transport error. It names the fragment and nothing else: there is no environment
 * variable and no entry field for the protocol, so a sentence naming one would be advertising a spelling
 * that does not parse.
 *
 * WHAT IS CLASSIFIED, and why each is a protocol failure rather than a dead connection:
 *   - `Protocol error`, `ERR_HTTP2_ERROR`, `Expected HTTP/, RTSP/ or ICE/` — the peer answered bytes that
 *     are not HTTP/2 (or, for the last one, not HTTP at all). Nothing was retried by the SDK: there is no
 *     response to retry.
 *   - `isDeadHttp2Stream` — the H2 session died under the request. It is the SAME set `midStreamTransient`
 *     treats as retryable, and that is the point: those stay retryable at the SDK level (the strategy
 *     relabels them TRANSIENT), and only a failure that SURVIVES every attempt arrives here — at which
 *     point the useful thing to say is not "it died again" but "this endpoint may not speak HTTP/2".
 *
 * NOT applied when the spec already asked for 1.1: then the transport is the person's choice, the
 * fragment is already in the spec, and telling them to write it again would be noise. `http1` is the
 * target's own flag, so this reads the same decision the client was built from.
 */
function httpProtocolError(e: unknown, http1: boolean): Error | undefined {
  if (http1) return undefined;
  const msg = errMessage(e);
  const code = (e as { code?: unknown })?.code;
  // THE TRANSPORT FAILED, and `isDeadHttp2Stream` is reached only AFTER the SDK's own retry budget: a
  // session that died once is relabelled TRANSIENT by `H2AwareRetryStrategy` and re-sent, so what arrives
  // here died every time — which is what a peer that does not speak HTTP/2 looks like once the retries
  // are spent. The three literal shapes are what a 1.1-only peer produces on the FIRST attempt.
  const protocol = /Protocol error/.test(msg) ||
    code === "ERR_HTTP2_ERROR" ||
    /Expected HTTP\/, RTSP\/ or ICE\//.test(msg) ||
    isDeadHttp2Stream(e);
  if (!protocol) return undefined;
  return new Error(
    `bedrock: this endpoint did not answer HTTP/2 (${msg}). loom speaks HTTP/2 to a custom endpoint, ` +
      `which is what a VPC endpoint, a gateway and the service itself speak; if it speaks HTTP/1.1 ` +
      `only, write bedrock:MODEL@URL#http=1.1`,
    { cause: e },
  );
}

/** The message off an unknown throw, for a log line that has to say something. */
function errMessage(e: unknown): string {
  const m = (e as { message?: unknown })?.message;
  return typeof m === "string" && m.length ? m : String(e);
}

/**
 * The request fields that make a Converse STREAM report progress, and without which it mostly does not.
 *
 * Measured 2026-09-25 against Opus 5 (`retry.ts` has the table):
 *
 * - **Tool input is BUFFERED by the service unless asked otherwise.** A 300-line tool argument arrived as
 *   one 31.6 s silence and then a burst; with `anthropic_beta: fine-grained-tool-streaming-2025-05-14` the
 *   same call's longest gap was 1.6 s. Accepted by Opus 5 and Haiku 4.5 alike. The one cost the docs name
 *   — input may be cut off mid-JSON at `max_tokens` — is handled in `assembleConverse`, and measured to
 *   match the non-streamed call, which returns `input: {}` for a truncated call.
 * - **Opus 5 thinks without being asked, SILENTLY.** Its reasoning is encrypted, so the block arrives whole
 *   after the thinking is done: 38.0 s before the FIRST event on a 5k-token think, and ~6 min at the
 *   32k budget. `thinking: {type: "adaptive", display: "summarized"}` streams a summary instead (first
 *   event 4.0 s on the same prompt, longest gap 5.8 s; 5097 vs 5245 output tokens, 57.8 vs 60.2 s total,
 *   so the thinking itself is not visibly changed). ONLY for Opus 5: Haiku 4.5 and Sonnet 4.5 refuse it
 *   ("adaptive thinking is not supported on this model"), Opus 4.1 refuses the tag, and a model that
 *   must be asked to think is not asked, so it has nothing silent to stream.
 *
 * The reasoning TEXT that comes back is therefore a readable summary now, where it was always "", so it
 * is persisted in the transcript and sent back with its signature like any other reasoning block.
 *
 * Only for an Anthropic model: the fields are Anthropic's, and another family on Bedrock would refuse them.
 */
export function streamingFields(modelId: string): Record<string, unknown> {
  if (!/anthropic\.claude/.test(modelId)) return {};
  return {
    anthropic_beta: ["fine-grained-tool-streaming-2025-05-14"],
    ...(/anthropic\.claude-opus-5/.test(modelId)
      ? { thinking: { type: "adaptive", display: "summarized" } }
      : {}),
  };
}

/**
 * A `ConverseStream` event sequence, assembled into EXACTLY the body a non-streamed `Converse` returns
 * — `{output: {message}, stopReason, usage, metrics}` — so that `parseTurn` is the one parser for both
 * and the turn cannot differ by construction. `tests/stream_differential_test.ts` checks that claim
 * over scripted answers, and the live check in `loom-hq/docs/streaming.md` against the real service.
 *
 * `onEvent` is called for EVERY event, before it is applied: it is what re-arms the stall watchdog, so
 * an event that throws while being assembled has still proved the connection alive.
 *
 * The rules, each one the non-streamed shape it must reproduce:
 * - a block is keyed by `contentBlockIndex` and the message is the blocks in index order;
 * - `contentBlockStart` carries a tool call's id, name and `type`; its `input` arrives as JSON TEXT
 *   deltas and is parsed at `contentBlockStop`. An empty or unparseable input — a call cut off at
 *   `max_tokens` — becomes `{}`, which is what the non-streamed call returns for the same case (measured);
 * - reasoning arrives as `text` and `signature` deltas (and `redactedContent` bytes), into ONE
 *   `reasoningContent.reasoningText` block;
 * - `messageStop` carries `stopReason` (and `additionalModelResponseFields`), `metadata` the `usage` —
 *   including `cacheReadInputTokens`/`cacheWriteInputTokens`, measured present in the stream — and
 *   `metrics`.
 */
export async function assembleConverse(
  // deno-lint-ignore no-explicit-any -- the SDK's event union; each member is read by its key.
  stream: AsyncIterable<Record<string, any>> | Iterable<Record<string, any>>,
  onEvent?: () => void,
): Promise<Record<string, unknown>> {
  const blocks = new Map<number, Block>();
  const inputs = new Map<number, string>();
  const out: Record<string, unknown> = {};
  let role = "assistant";
  const at = (i: number): Block => {
    let b = blocks.get(i);
    if (!b) blocks.set(i, b = {});
    return b;
  };
  for await (const ev of stream) {
    onEvent?.();
    if (ev.messageStart) role = ev.messageStart.role ?? role;
    else if (ev.contentBlockStart) {
      const i = ev.contentBlockStart.contentBlockIndex ?? 0;
      const start = ev.contentBlockStart.start ?? {};
      if (start.toolUse) {
        at(i).toolUse = { ...start.toolUse };
        inputs.set(i, "");
      }
    } else if (ev.contentBlockDelta) {
      const i = ev.contentBlockDelta.contentBlockIndex ?? 0;
      const d = ev.contentBlockDelta.delta ?? {};
      const b = at(i);
      if (d.text !== undefined) b.text = (b.text ?? "") + d.text;
      else if (d.toolUse) inputs.set(i, (inputs.get(i) ?? "") + (d.toolUse.input ?? ""));
      else if (d.reasoningContent) {
        const r = d.reasoningContent;
        b.reasoningContent ??= {};
        if (r.redactedContent !== undefined) {
          const prev: Uint8Array | undefined = b.reasoningContent.redactedContent;
          b.reasoningContent.redactedContent = prev
            ? concatBytes(prev, r.redactedContent)
            : r.redactedContent;
        } else {
          const t = b.reasoningContent.reasoningText ??= { text: "" };
          if (r.text !== undefined) t.text += r.text;
          if (r.signature !== undefined) t.signature = (t.signature ?? "") + r.signature;
        }
      }
    } else if (ev.contentBlockStop) {
      const i = ev.contentBlockStop.contentBlockIndex ?? 0;
      const b = blocks.get(i);
      if (b?.toolUse) b.toolUse.input = parseToolInput(inputs.get(i) ?? "");
    } else if (ev.messageStop) {
      out.stopReason = ev.messageStop.stopReason;
      if (ev.messageStop.additionalModelResponseFields !== undefined) {
        out.additionalModelResponseFields = ev.messageStop.additionalModelResponseFields;
      }
    } else if (ev.metadata) {
      if (ev.metadata.usage) out.usage = ev.metadata.usage;
      if (ev.metadata.metrics) out.metrics = ev.metadata.metrics;
    }
  }
  // A tool block whose stop never came (the stream ended early without an exception) still gets an
  // input, so a half-assembled call cannot reach the agent with `input` missing.
  for (const [i, b] of blocks) {
    if (b.toolUse && b.toolUse.input === undefined) {
      b.toolUse.input = parseToolInput(inputs.get(i) ?? "");
    }
  }
  // NO STOP EVENT, NO ANSWER. Measured through the real SDK: an HTTP/2 RST, a destroyed session and an
  // early END_STREAM all end this iterator QUIETLY — no exception — so without this check a dropped
  // connection is a successful half-answer.
  if (!("stopReason" in out)) throw new StreamTruncatedError("bedrock");
  const content = [...blocks.entries()].sort(([a], [b]) => a - b).map(([, b]) => b);
  return { output: { message: { role, content } }, ...out };
}

function concatBytes(a: Uint8Array, b: Uint8Array): Uint8Array {
  const c = new Uint8Array(a.length + b.length);
  c.set(a);
  c.set(b, a.length);
  return c;
}

/**
 * A Converse response as an `AssistantTurn`.
 *
 * Separate and exported so its edge cases are testable without HTTP — the interesting one
 * being a turn with **neither** text nor a tool call. That is not a transport failure, so
 * nothing upstream flags it, but it is unusable: the agent would write nothing to its
 * buffer and park, which looks from the outside like a task silently ignored. Raising it
 * as an error routes it to the one place that already reports provider trouble and, in a
 * conversation, parks so you can retry. `stopReason` is included because it names the
 * cause — `max_tokens` means the budget went on reasoning, not on an answer.
 */
/** Converse's `stopReason` values that mean the service refused the content (API reference, StopReason). */
export const BEDROCK_REFUSALS: ReadonlySet<string> = new Set([
  "content_filtered",
  "guardrail_intervened",
]);

// deno-lint-ignore no-explicit-any -- a decoded JSON body; narrowing it here buys nothing.
export function parseTurn(data: Record<string, any>, maxTokens?: number): AssistantTurn {
  const content: Block[] = data.output?.message?.content ?? [];
  const text = content.filter((b) => b.text).map((b) => b.text).join("");
  const toolCalls = content
    .filter((b) => b.toolUse)
    .map((b, j) => ({
      id: b.toolUse.toolUseId ?? `t${j}`,
      name: b.toolUse.name,
      arguments: b.toolUse.input ?? {},
    }));
  // A REFUSAL, before the empty-turn check that used to swallow it: `content_filtered` arrived as an
  // empty turn with only reasoning (4 turns since 09-25, the same content filtered every time), and a
  // `guardrail_intervened` turn carries the guardrail's canned text, which is not an answer either.
  // Whatever the content, the signal is the outcome — see `ContentRefusal`.
  if (BEDROCK_REFUSALS.has(data.stopReason)) {
    throw new ContentRefusal("bedrock", "stopReason: " + data.stopReason);
  }
  const u = data.usage ?? {};
  const usage = {
    input: u.inputTokens ?? 0,
    output: u.outputTokens ?? 0,
    ...(u.cacheReadInputTokens ? { cacheRead: u.cacheReadInputTokens } : {}),
    ...(u.cacheWriteInputTokens ? { cacheWrite: u.cacheWriteInputTokens } : {}),
    ...(hour(u.cacheDetails) ? { cacheWrite1h: hour(u.cacheDetails) } : {}),
  };
  if (!text && !toolCalls.length) {
    const why = data.stopReason ?? "unknown";
    // Naming the reasoning is the difference between a baffling error and an obvious one:
    // the tokens were spent, just not on anything we can act on.
    const reasoned = content.some((b) => b.reasoningContent);
    const spent = data.usage?.outputTokens;
    const message =
      `bedrock returned an empty turn (stopReason: ${why}) — no text and no tool call` +
      (reasoned ? `, only reasoning (${spent ?? "?"} output tokens)` : "") +
      (why === "max_tokens" ? `; raise --max-tokens above ${maxTokens ?? "the default"}` : "");
    // The reasoning ran into the cap: a second draw can answer (`ReasoningOnlyTurn`, retried by the agent).
    if (reasoned && why === "max_tokens") throw new ReasoningOnlyTurn(message, usage);
    throw new Error(message);
  }
  const reasoning = content.find((b) => b.reasoningContent)?.reasoningContent?.reasoningText;
  return {
    text,
    toolCalls,
    // Keep it when EITHER part is present. On bedrock `text` is "" unless the model was sent
    // `thinking.display: "summarized"` (Opus 5, `streamingFields`) — the thinking is encrypted and
    // arrives as `signature` (measured: 0 chars of text, 14,212 chars of signature on one call). Gating
    // on `text` therefore discarded every reasoning block loom ever received, so each turn was sent back
    // with no record of what the model had already worked out.
    ...(reasoning?.text || reasoning?.signature
      ? {
        reasoning: {
          text: reasoning.text ?? "",
          ...(reasoning.signature ? { signature: reasoning.signature } : {}),
        },
      }
      : {}),
    usage,
  };
}

/**
 * The exception events the service sends MID-STREAM that the next request can fix — the SDK's error
 * `name`s, measured through the real SDK from frames encoded with its own codec (2026-09-25). They are the
 * stream's equivalents of the statuses the SDK retries before a response exists: a throttle (429), a
 * model or service error (5xx). `ValidationException` is deliberately absent: it goes to the rejection
 * path (`converseRejection`), because the same request is refused the same way every time.
 */
const MID_STREAM_TRANSIENT = new Set([
  "ThrottlingException",
  "ModelStreamErrorException",
  "ServiceUnavailableException",
  "InternalServerException",
]);

/**
 * A connection that died under a stream. An HTTP/2 RST mid-answer surfaces through the SDK as
 * `ERR_HTTP2_STREAM_ERROR` ("Stream closed with error code NGHTTP2_INTERNAL_ERROR", measured) — or, if it
 * lands between reads, as a QUIET end, which `StreamTruncatedError` catches — and a socket as the usual
 * errno codes.
 */
const TRANSPORT_CODES = new Set([
  "ERR_HTTP2_STREAM_ERROR",
  "ERR_HTTP2_SESSION_ERROR",
  "ERR_HTTP2_GOAWAY_SESSION",
  "ERR_STREAM_PREMATURE_CLOSE",
  "ECONNRESET",
  "EPIPE",
  "ECONNABORTED",
  "ETIMEDOUT",
]);

/** Is this mid-stream failure one a NEW request can fix? The four exception events above, a stream that
 * ended with no stop event (`StreamTruncatedError`), and a connection that died under it. */
export function midStreamTransient(e: unknown): boolean {
  // deno-lint-ignore no-explicit-any
  const err = e as any;
  return MID_STREAM_TRANSIENT.has(err?.name) || e instanceof StreamTruncatedError ||
    isDeadHttp2Stream(e) || TRANSPORT_CODES.has(err?.code);
}

/**
 * A Converse error as a `ProviderRejection`, or undefined when it is not a refusal of the REQUEST.
 *
 * Classified from what the SDK hands us: `$metadata.httpStatusCode` (400 for `ValidationException`,
 * 429 for `ThrottlingException`, none at all for a timeout or an abort) — never from the words, so a
 * throttle is never read as poison whatever its message says.
 *
 * Then LOCATED, from the words, against the request that was actually sent. What each measured refusal
 * (2026-09-25, claude-haiku-4-5) maps to:
 *
 *     "...at messages.N.content.M is blank"               that block
 *     "...image.source.bytes: image exceeds 5 MB..."       that block (messages.N.content.M)
 *     "...image dimensions exceed max allowed size..."     that block
 *     "The content field ... at messages.N is empty"       that message
 *     "`tool_use` ids were found without `tool_result`"    the call, by id — when exactly one
 *     "number of toolResult blocks at messages.N ..."      the one result no call asked for, if one
 *     "text content blocks must contain non-whitespace"    NO path: the message whose text is all
 *                                                          whitespace, only if exactly one is
 *     "Could not process image"                            NO path: the image, only if exactly one
 *     "The document file name can only contain..."         NOT located: no path, and send-time
 *                                                          sanitising means the name on the wire is
 *                                                          not the transcript's anyway
 *     "You can’t include more than 5 documents in a        the OLDEST document in the request
 *      request..."
 *     "Too much media: N document pages + M images > 100"   the OLDEST attachment of the kinds that
 *                                                          spend the budget (a PDF over another
 *                                                          document) — only the kind ALONE past the
 *                                                          limit, when one is
 *
 * The last two are the COUNT refusals, and they are different in kind: no block is WRONG, the request
 * simply holds too many, and nothing in the message names one. The culprit is the OLDEST — the newest
 * attachments are the ones being worked on, which is the same rule `capAttachments` drops by. They are
 * PREVENTED (`./attachment_cap.ts`) as well as located, because prevention cannot help a history that
 * is already past the cap: this is the mapping that heals tonight's conversation.
 *
 * A candidate that is not exactly one is NOT guessed at: the culprit is left undefined, and the agent
 * fails exactly as before rather than deleting the wrong thing.
 */
export function converseRejection(
  e: unknown,
  conv: Block[],
  origins: WeakMap<object, Culprit>,
  /** The request's own messages, for the fallback's oldest-first walk. Optional: without it, a refusal
   * that names nothing is left unrepaired, exactly as before. */
  request: readonly ChatMessage[] = [],
): ProviderRejection | undefined {
  // deno-lint-ignore no-explicit-any
  const err = e as any;
  // MID-STREAM a refusal carries no HTTP status — it is an exception EVENT inside a 200 response, and the
  // SDK's error has no `$metadata` status at all (measured: `ValidationException`, `$fault: "client"`,
  // status undefined). Its modelled TYPE is then the structured signal, and it means what 400 means.
  const status = err?.$metadata?.httpStatusCode ??
    (err?.name === "ValidationException" ? 400 : undefined);
  if (!isInvalidStatus(status)) return undefined;
  const message = String(err?.message ?? e);
  const named = locateInConverse(message, conv, origins, request);

  const fallback = named ? undefined : allAttachments(attachmentCulprits(request));
  return new ProviderRejection(
    message,
    "bedrock",
    status,
    named ?? fallback?.[0],
    {
      cause: e,
      ...(fallback ? { fallback: { culprits: fallback } } : {}),
    },
  );
}

function locateInConverse(
  message: string,
  conv: Block[],
  origins: WeakMap<object, Culprit>,
  /** The request's own messages: what each wire message CAME FROM, and what role it is. */
  request: readonly ChatMessage[],
): Culprit | undefined {
  const one = (xs: object[]) => (xs.length === 1 ? origins.get(xs[0]) : undefined);
  const real = (m: Block) => ((m?.content ?? []) as Block[]).filter((b) => !b.cachePoint);

  const unanswered = /ids were found without `tool_result` blocks immediately after: (.+?)\. Each/
    .exec(message);
  if (unanswered) {
    const ids = unanswered[1].split(/,\s*/);
    if (ids.length !== 1) return undefined;
    return one(conv.flatMap(real).filter((b) => b.toolUse?.toolUseId === ids[0]));
  }
  if (/number of toolResult blocks at messages\.\d+/.test(message)) {
    const at = wirePath(message)!.message;
    const asked = new Set(
      real(conv[at - 1]).filter((b) => b.toolUse).map((b) => b.toolUse.toolUseId),
    );
    return one(real(conv[at]).filter((b) => b.toolResult && !asked.has(b.toolResult.toolUseId)));
  }
  // A SIGNED THINKING BLOCK BOUND TO A PREFIX THAT MOVED, FIRST — its path names the turn's TEXT, and
  // repairing that leaves the stale signature in place (issue #3). What goes is the reasoning of that turn
  // and of every later assistant turn, in one pass.
  const stale = staleSignature(message, (i) => origins.get(conv[i])?.index, request);

  if (stale) return stale;
  const path = wirePath(message);
  if (path) {
    const m = conv[path.message];
    if (!m) return undefined;
    if (path.block === undefined) return origins.get(m);
    const b = (m.content as Block[])[path.block];
    return b ? origins.get(b) : undefined;
  }
  if (/text content blocks must contain non-whitespace text/.test(message)) {
    return one(
      conv.filter((m) => real(m).every((b) => typeof b.text === "string" && !b.text.trim())),
    );
  }
  if (/Could not process image/.test(message)) {
    return one(attachments(conv, "image"));
  }
  // THE COUNT REFUSALS. The apostrophe in "can’t" is the service's own U+2019, so it is matched around
  // rather than spelled — a regex with a plain "'" misses the message entirely.
  if (/include more than \d+ documents in a request/.test(message)) {
    return oldest(attachments(conv, "document"), origins);
  }
  const media = /Too much media: (\d+) document pages \+ (\d+) images > (\d+)/.exec(message);
  if (media) {
    // ONE budget, two kinds spending it, and the numbers say which kind a quarantine can help with. A
    // kind that is ALONE past the limit is the only one worth taking from: "140 document pages + 1 images
    // > 100" is not repaired by the image, and taking it cost the image and the one retry for nothing.
    // Otherwise the OLDEST of the kinds that spend — not images first, which took the image the person
    // had just attached over a PDF from hours ago. A document spends only if it has PAGES: a PDF does, a
    // txt document measured 0 (`attachment_limits.ts`), so documents that are PDFs are preferred.
    const [pages, images, max] = media.slice(1).map(Number);
    const docs = attachments(conv, "document");
    const paged = docs.filter((b) => b.document?.format === "pdf");
    const spending = paged.length ? paged : docs;
    const candidates = pages > max
      ? spending
      : images > max
      ? attachments(conv, "image")
      : [...(images ? attachments(conv, "image") : []), ...(pages ? spending : [])];
    const inOrder = attachments(conv, "any").filter((b) => candidates.includes(b));
    return oldest(inOrder, origins);
  }
  if (/Too much media/.test(message)) {
    return oldest(attachments(conv, "image"), origins) ??
      oldest(attachments(conv, "document"), origins);
  }
  return undefined;
}

/** Every `image` or `document` block in the request (`any`: both), oldest first — inside a toolResult too. */
function attachments(conv: Block[], kind: "image" | "document" | "any"): Block[] {
  const real = (m: Block) => ((m?.content ?? []) as Block[]).filter((b) => !b.cachePoint);
  const is = (x: Block) => kind === "any" ? Boolean(x.image || x.document) : Boolean(x[kind]);
  return conv.flatMap(real).flatMap((b) =>
    b.toolResult ? (b.toolResult.content as Block[]).filter(is) : is(b) ? [b] : []
  );
}
