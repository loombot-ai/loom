// The two helpers `bedrock.ts` and `anthropic.ts` had as COPIES (round-2 D5) — one identical, one drifted.
// Only these two: they say nothing about either wire format. The wire-shaped helpers (`attachments`,
// `nonBlank`, `toBlocks`, `bedrockDocumentName`) stay per provider, for the reason `bedrock.ts` gives
// for `bedrockDocumentName`: each follows its own API's rules, and a shared copy would couple them.
// Import-free but for a type, so `anthropic.ts` still does not load the AWS SDK.

import type { Culprit } from "./rejection.ts";

/**
 * The first of `blocks` that came from the transcript. Several candidates are fine here: a count refusal
 * is about the REQUEST holding too many, and the oldest is the deterministic choice, not a guess. A block
 * with no origin (a placeholder, a synthesised one) is skipped rather than refused, because dropping it
 * would repair nothing.
 */
export function oldest(
  blocks: readonly object[],
  origins: WeakMap<object, Culprit>,
): Culprit | undefined {
  for (const b of blocks) {
    const c = origins.get(b);
    if (c) return c;
  }
  return undefined;
}

/**
 * A streamed tool call's accumulated input JSON, as the tool's INPUT OBJECT. Empty, unparseable (cut off
 * mid-JSON at max_tokens — fine-grained streaming sends partial JSON) or NOT AN OBJECT all give `{}`.
 *
 * Why an object, always: both APIs define a tool's input as one. Anthropic's Messages API types
 * `tool_use.input` as an object and requires a tool's `input_schema` to be `type: "object"`; Bedrock
 * Converse types `ToolUseBlock.input` as a bare "JSON value" but its `ToolInputSchema` says "The top level
 * schema type must be object" — so an input that conforms to the tool is an object on both. The copies had
 * drifted: Bedrock's passed any JSON value through (an array or a number reached the agent as that
 * value, and was re-sent to the model as a tool input its own schema forbids); Anthropic's gave `{}`.
 * `{}` is also what the non-streamed call returns for the cut-off case (measured on Converse).
 */
export function parseToolInput(json: string): Record<string, unknown> {
  if (!json.trim()) return {};
  try {
    const v = JSON.parse(json);
    return v && typeof v === "object" && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
}
