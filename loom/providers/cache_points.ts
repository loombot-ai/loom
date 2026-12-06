// Where the prompt-cache points go — shared by `bedrock.ts` (Converse `cachePoint`) and `anthropic.ts`
// (Messages `cache_control`), which put them at the SAME places. Its own import-free file because
// `anthropic.ts` must not import `bedrock.ts` and with it the AWS SDK (`factory.ts`).

/**
 * Where to put cache points, given how many wire messages there are and which one is the newest
 * ASSISTANT message.
 *
 * **Prompt caching bills the uncached tail only.** Measured against Bedrock: a 5604-token prefix
 * behind a cache point billed `inputTokens: 9` on the second call, with `cacheRead: 5604`. Since
 * loom's transcript is append-only within a run, the whole prefix is cacheable.
 *
 * Up to three points, and the system prompt's is the fourth (added by the caller; five earns
 * `A maximum of 4 blocks with cache_control may be provided`):
 *
 *  - **The LAST message.** Everything this request sends is then written, so the next request reads
 *    all of it. This point used to trail the tail on a stride of 8, on the reasoning that "a write
 *    costs more than a read" — but the alternative to writing a token is not reading it, it is paying
 *    FULL input price for it on every turn until the stride catches up. On Bedrock a write is billed
 *    like input (Anthropic: 1.25x), a read at a tenth. Replayed over 19,349 real requests (every
 *    handoff log on this machine, 2026-09-27), the stride left 52.7M tokens uncached — 12% of the bill.
 *  - **The end of the PREVIOUS request** — the message just before the newest assistant message,
 *    since that assistant message is the previous request's answer. That request wrote its tail
 *    there, so this is where the read lands. Named explicitly rather than trusted to the provider's
 *    lookback (Bedrock does look back — measured, a point two messages on read the older entry — but
 *    only over a bounded number of blocks, and a turn of parallel tool results can exceed it).
 *  - **The newest multiple of `stride`**, a fixed anchor for a request whose predecessor ended
 *    somewhere else: a compaction fork, a resumed session, a retried call. It moves once per stride.
 *
 * **The default TTL is 5 minutes** (`cacheDetails: [{ttl: "5m"}]`) — so this is an optimisation,
 * never something correctness may depend on. On a model that takes one, `cacheTtls` gives each point
 * its lifetime.
 */
export function cachePositions(
  count: number,
  lastAssistant = -1,
  stride = 8,
  pin = -1,
): Set<number> {
  const at = new Set<number>();
  if (count < 1) return at;
  at.add(count - 1);
  if (lastAssistant >= 1 && lastAssistant < count) at.add(lastAssistant - 1);
  // THE PIN REPLACES THE STRIDE ANCHOR, and never adds a fifth point: Bedrock allows four, and the
  // system prompt's is one. `pin` is `stableEnd`'s answer - the last message the next request is sure
  // to send unchanged - so it is a point that WILL be read, where the stride anchor in a
  // document-reading loop is a point that never is (issue #5). -1 keeps today's behaviour exactly.
  at.add(pin >= 0 && pin < count ? pin : Math.floor((count - 1) / stride) * stride);
  return at;
}

/** A Converse wire message: the shape `toConverse` builds and `stableEnd` reads. Structural on purpose -
 *  this file imports nothing (see its header), and a cache point only ever needs `content`. */
interface WireMessage {
  readonly content?: unknown;
}
/** A Converse block, read by key: the service's shape, not ours. */
interface WireBlock {
  readonly document?: unknown;
  readonly image?: unknown;
  readonly toolResult?: { readonly content?: readonly WireBlock[] };
}

/**
 * THE LAST WIRE MESSAGE THE NEXT REQUEST IS SURE TO SEND UNCHANGED, or -1 when nothing is at its cap.
 *
 * **WHY THIS EXISTS (issue #5, part (c) of #1).** Once a kind's per-request count is FULL,
 * `capAttachments` keeps the newest `perRequest` and leaves the OLDEST kept one out of the next
 * request that adds one - so the prefix changes at that block's message on every turn of a
 * document-reading loop, and the tail/previous-request/stride points all sit AFTER it, inside the
 * region that just changed. Measured on Terminal-Bench 2 `financial-document-processor` (6 PDFs,
 * Bedrock Converse's 5-document cap): cache-read share 0.17 with those points, 0.87 with this one.
 *
 * THE MESSAGE BEFORE THE OLDEST STILL-SENT ATTACHMENT IS WHERE THE NEXT PREFIX ENDS: that attachment
 * is the one the next request drops, so everything up to the message before it is byte-identical.
 *
 * COUNTED ON THE WIRE, the way `attachments` counts: images and documents alike, and a block nested
 * inside a `toolResult` belongs to the message that CARRIES the toolResult (a Converse message is the
 * unit a cache point attaches to). -1 when no kind is at its cap, which is every request that is not
 * dropping anything - so a request that never fills a cap is byte-identical to what it was.
 */
export function stableEnd(
  out: readonly WireMessage[],
  limits: { document: { perRequest: number | null }; image: { perRequest: number | null } },
): number {
  const first: Record<string, number> = {};
  const count: Record<string, number> = { document: 0, image: 0 };
  const visit = (b: WireBlock, i: number) => {
    if (!b || typeof b !== "object") return;
    for (const kind of ["document", "image"] as const) {
      if (b[kind]) {
        count[kind]++;
        first[kind] ??= i;
      }
    }
    for (const r of b.toolResult?.content ?? []) visit(r, i);
  };
  out.forEach((m, i) => {
    for (const b of (m.content as WireBlock[] | undefined) ?? []) visit(b, i);
  });
  let end = -1;
  for (const kind of ["document", "image"] as const) {
    const cap = limits[kind].perRequest;
    if (cap === null || count[kind] < cap || first[kind] === undefined) continue;
    // THE EARLIEST WINS when both kinds are full: a point after the earlier one is inside the region
    // the next request changes, so it would be a point that never reads.
    const at = first[kind] - 1;
    if (at >= 0 && (end < 0 || at < end)) end = at;
  }
  return end;
}

/** The index of the newest assistant message, or -1 — the argument `cachePositions` wants. */
export function lastAssistantIndex(messages: readonly Record<string, unknown>[]): number {
  for (let i = messages.length - 1; i >= 0; i--) if (messages[i].role === "assistant") return i;
  return -1;
}

/**
 * Whether `model` takes prompt-cache points AT ALL — the gate on every point, as `acceptsTtl` gates their
 * lifetimes. The AWS Bedrock prompt-caching guide lists Converse `cachePoint` for Claude only (its table;
 * its OpenAI rows are the Responses API, a different field) and for Amazon Nova ("Nova models shown as
 * supporting Explicit Prompt Caching in their model cards also let you specify cache checkpoints").
 * Measured 2026-09-29, one Converse call each with and without points: Nova Micro, Lite, Pro and 2 Lite
 * accept them and WRITE the cache (`cacheWriteInputTokens` 5-51); Claude Sonnet 4, Opus 4.1 and Haiku 4.5
 * accept them; DeepSeek v3.2, Qwen3 Coder, GLM 4.7, Devstral 2, MiniMax M2.5, gpt-oss-120b and Kimi K2.5
 * REFUSE the request ("You invoked an unsupported model or your request did not allow prompt caching"),
 * Kimi K3 too ("This model doesn't support the cachePoint field") — and every one of them answers the
 * same request without points. So any other model gets none: its request is byte-identical to what
 * `--no-cache` sent before round-2 D3 removed it. Not a switch — the model decides, nothing else.
 *
 * EXACT on the last measurement, both directions: `tools/bedrock_cache_probe.ts` sends every text model
 * and inference profile in us-west-2 and us-east-1 a ~5.5k-token request with a point, and a test pins
 * this regex to the ids it recorded (`tools/bedrock_cache_probe.json`) as accepting AND reading back —
 * 62 of 202 on 2026-09-29, the rest refused. Two families read that AWS's table does not list: Amazon
 * Nova (only its prose mentions it) and the LEGACY Claude Sonnet 4 / Opus 4.1. Unmeasured, gated in by
 * family: Claude Fable 5 / 5.1 (this account's retention mode refuses them outright).
 */
export function acceptsCachePoints(model: string): boolean {
  return /claude-|amazon\.nova-/.test(model);
}

/** A cache point's lifetime. Only these two exist (Bedrock refuses `10m`, `30m`, `2h`, `24h`). */
type CacheTtl = "5m" | "1h";

/**
 * Whether `model` accepts a `ttl` on a cache point. The AWS Bedrock prompt-caching guide lists Claude
 * Opus 4.5 to 5, Sonnet 4.5 to 5, Haiku 4.5 and Fable 5 (the Anthropic API documents 1h for the same
 * families); `ttl: "1h"` was measured accepted on Opus 5.5 (`us.anthropic.claude-opus-5-5`,
 * `cacheDetails: [{ttl: "1h", inputTokens: 12183}]`, then read in full). Matches a Bedrock id
 * (`us.anthropic.claude-opus-4-5-20251101-v1:0`) and an Anthropic API one (`claude-opus-4-5`) alike.
 * Anything else gets no `ttl` field at all: its request is byte-identical to the 5-minute default.
 */
export function acceptsTtl(model: string): boolean {
  return /claude-(?:(?:opus|sonnet)-(?:4-[5-9]|5)|haiku-4-5|fable-5)(?![0-9])/.test(model);
}

/**
 * The TTL of each point `cachePositions` picked, or `undefined` everywhere when the caller does not keep
 * its prefix long (`long` false: a sub-agent, or a model without `ttl`) — the caller then sends no field.
 * Under `long` the system prompt's point is always `1h` (it precedes every other point).
 *
 * **The rule (Xiaohu, 2026-09-27): the stride point is `1h`; the tail and the previous request's tail are
 * `5m`** — the tail even when it lands ON a stride message. The stride prefix is then first WRITTEN at 5m
 * as a tail, and the NEXT request puts the 1h stride marker on it, below that request's highest cache hit.
 * Anthropic's prompt-caching page (which covers Bedrock) documents what follows: "marking a block with
 * cache_control writes exactly one cache entry: a hash of the prefix ending at that block", so the marker
 * writes a 1-hour entry there; and mixed TTLs bill 1-hour writes for (B - A), B the highest 1-hour block
 * AFTER the highest hit A, so it costs nothing. Observed identically on Bedrock (probe Y, Opus 5.5). Every
 * later request re-marks it, re-writing the entry, so it lives an hour from the LATEST request.
 *
 * If Bedrock diverges from that documented behaviour: not creating the entry, a pause costs what it costs
 * without this (the saving vanishes silently, nothing gets worse); billing the upgrade, each stride
 * segment pays the 1-hour write once. The handoff log shows the first: an Opus root turn after a >5-minute
 * gap with cache read near 0 (tracking:prompt-cache).
 *
 * One exception, for the documented ORDER (1-hour entries before 5-minute ones): a previous tail BEFORE a
 * 1h stride point — a request that added several messages and crossed a multiple of `stride` with its
 * tail past it — is `1h` too. It sits at the cache hit, so it bills nothing.
 */
export function cacheTtls(
  positions: Iterable<number>,
  count: number,
  long: boolean,
  stride = 8,
): Map<number, CacheTtl | undefined> {
  const anchor = Math.floor((count - 1) / stride) * stride;
  // A stride point that IS the tail is a tail (5m), and then nothing before it needs 1h for the order.
  const hourUpTo = anchor < count - 1 ? anchor : -1;
  const out = new Map<number, CacheTtl | undefined>();
  for (const i of positions) out.set(i, long ? (i <= hourUpTo ? "1h" : "5m") : undefined);
  return out;
}

/** The cache point's own fields for a TTL: `{}` for none, so the request is today's byte for byte. */
export function ttlField(ttl: CacheTtl | undefined): { ttl?: CacheTtl } {
  return ttl ? { ttl } : {};
}
