// A JSON Schema from `z.toJSONSchema` -> the two halves every tool declaration needs.
//
// Shared because it was written twice — `worker/agent.ts` for the native tools and
// `repl/js_repl.ts` for the in-code helpers — and both copies encoded the same two non-obvious
// decisions. Either could have been changed alone and the drift would have been silent: the model would
// read one shape on the wire while the agent read another out of `help(x)`.
//
// **It takes the SCHEMA, not the Zod object, and that is deliberate.** Accepting a `z.ZodType` would
// mean importing zod here, and this module is imported by the sandboxed repl child — which is spawned by
// path with no `--config`, so it pins zod's version IN its specifier. A third copy of that pin is worse
// than one extra call at each site, so each caller runs `z.toJSONSchema` itself and passes the result.
// This file therefore imports nothing at all.

/** A tool description and its schema, split the way both providers and `renderSpec` want them. */
interface SplitSchema {
  description: string;
  // deno-lint-ignore no-explicit-any -- JSON Schema; narrowing it here buys nothing.
  schema: any;
}

/**
 * Two decisions live here, and both are easy to get wrong in only one place:
 *
 *  - **`$schema` is stripped.** It names the JSON Schema dialect, no provider reads it, and it would
 *    otherwise ride along on every request for the life of the process.
 *  - **The root `description` is LIFTED OUT.** `.describe()` on the object is the TOOL's description,
 *    and on the wire that is a sibling of the parameters rather than a member of them — bedrock wants it
 *    at `toolSpec.description`, openai at `function.description`, and `renderSpec` prints it above the
 *    parameter lines. Left inside, it would document the argument object instead of the tool.
 */
export function splitSchema(json: Record<string, unknown>): SplitSchema {
  const { $schema: _dialect, description, ...schema } = json;
  return { description: String(description ?? ""), schema };
}

/**
 * The native tool names, for the ONE purpose of recognising them when they are misused.
 *
 * A native tool is invoked by the provider, never from JavaScript, so `await repl_list()` in a repl is
 * a `ReferenceError` — and a bare one names the identifier without saying why it is absent, which reads
 * like a broken repl rather than the wrong calling mechanism. `js_repl.ts` turns that into an
 * explanation. Measured: I made this mistake myself mid-session, having written the prompt clause that
 * says a native tool is never callable from JS.
 *
 * Here rather than in `agent.ts` because the repl child cannot import `agent.ts` (its top-level stdin
 * loop would run), and a second hand-maintained copy of the list would drift silently — the hint would
 * go quiet for a tool that had been renamed, which is exactly when it is needed. `agent.ts` declares
 * `NATIVE_ARGS` as `satisfies Record<typeof NATIVE_TOOL_NAMES[number], z.ZodObject>`, so adding a tool
 * there without adding it here does not COMPILE.
 */
export const NATIVE_TOOL_NAMES = [
  "repl_run",
  "repl_sh",
  "file_write",
  "repl_stop",
  "repl_list",
  "wait",
] as const;
