// Helpers more than one adapter needs (round-2 D5 began it: `bedrock.ts` and `anthropic.ts` had COPIES,
// one of which drifted). Only these: they say nothing about either wire format. The wire-shaped helpers (`attachments`,
// `nonBlank`, `toBlocks`, `bedrockDocumentName`) stay per provider, for the reason `bedrock.ts` gives
// for `bedrockDocumentName`: each follows its own API's rules, and a shared copy would couple them.
// Import-free, so `anthropic.ts` still does not load the AWS SDK.

/**
 * A tool-call NAME as the wire may carry it back: `[A-Za-z0-9_-]`, at most 64 characters.
 *
 * The transcript keeps the name the model emitted, and the model can emit one no API will accept back:
 * the WebArena runs called `workers.playwright.submit_final_answer` as a direct tool, loom answered
 * "unknown tool" (correctly), and every later request was refused — Converse checks every `toolUse.name`
 * in the HISTORY against `[a-zA-Z0-9_-]+` (measured 2026-12-19: `ValidationException ... toolUse.name
 * failed to satisfy constraint`), 5,347 refusals in one rollout. The same request with the name rewritten
 * to `workers_playwright_submit_final_answer` — a name not in `toolConfig` — was ACCEPTED (measured; the `invalid_` prefix below keeps it inside the same pattern). The
 * Messages API and OpenAI declare the same pattern for tool names (not measured for names in history), so
 * all three adapters send this. A legal name comes back unchanged, so the common request is byte-identical.
 *
 * **An illegal name gets the prefix `invalid_`**, so it can never become a DECLARED tool's name: `repl.run`
 * mapped to plain `repl_run` would put a `repl_run` call in the history answered "unknown tool
 * repl.run", which teaches the model that `repl_run` is unknown. loom only ever answers such a call as
 * an unknown tool, so no reverse mapping is needed; the transcript keeps the real name.
 */
export function wireToolName(name: string): string {
  const s = String(name ?? "");
  if (/^[A-Za-z0-9_-]{1,64}$/.test(s)) return s;
  return ("invalid_" + s.replace(/[^A-Za-z0-9_-]/g, "_")).slice(0, 64);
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
