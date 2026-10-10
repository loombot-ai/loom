// `help(x)`, the ToolSpec renderer behind it, and the callable an MCP tool arrives as.
//
// The seam is "what a surface LOOKS like", against "which surfaces exist" (`namespaces.ts`) and "who
// starts them" (`../js_repl.ts`). Everything else REGISTERS help by calling `attachHelp`; only this module
// decides what help reads like, which is what keeps one format for a native verb, an MCP tool and a
// namespace. `toolFn` is here rather than beside the namespaces because a tool callable IS its own help:
// it is built from a spec and attaches that spec's rendering to itself.

import { call } from "./wire.ts";
import { signature, type ToolSpec } from "../verbspecs.ts";

// ── tools: a nested namespace, inspectable with `help(x)` and Object.keys() ─────
const INSPECT = Symbol.for("Deno.customInspect");

/**
 * A `ToolSpec` from a Zod object: the schema IS the declaration.
 *
 * Everything JSON Schema can say — property names, types, per-property prose, which are required — comes
 * from the Zod object, so there is no second copy to keep in step. The options argument carries only what
 * JSON Schema has no word for: the ORDER a positional helper takes its arguments in, and what the call
 * returns or throws.
 *
 * This replaced `deno doc --json` on this file's own source, pushed in by the harness at spawn. That
 * derived the same thing and cost a subprocess per process, a fallback signature for the window before
 * it landed, and a race the fallback existed to lose gracefully. A value has none of those.
 */

/** Renderers by subject, filled by `attachHelp` and read by `help`. Weak, so nothing is kept alive. */
const helpText = new WeakMap<object, () => string>();

// Agent-facing prose lives in `NATIVE_SPECS.help`, not here.
export function help(subject: unknown): string {
  if (subject === null || (typeof subject !== "object" && typeof subject !== "function")) {
    return `help(x) describes a verb, a namespace or a tool — got ${typeof subject}. Try help(workers).`;
  }
  const render = helpText.get(subject as object);
  // Named in the failure, because "undocumented" and "not a thing I gave you" are different problems and
  // the agent can act on the difference.
  return render
    ? render()
    : `no help for that. help(x) describes what this repl gave you — try help(workers) or help(read).`;
}

/**
 * Attach a description to a callable or a namespace, by BOTH routes the runtime offers.
 *
 * Two routes because the agent reaches this text two different ways and neither covers the other:
 *
 *  - `help(x)` reads the WeakMap. This is the one that reaches CONTEXT: a returned value never goes
 *    through `Deno.inspect`, so `return workers.weather.forecast` would throw (a function is not
 *    serialisable) and `return workers.weather` would give `{}` (functions drop out of JSON).
 *  - `Deno.inspect` reads the symbol, which is what `console.log` uses. That only reaches the LOG, never
 *    context — but measured, it is the difference between a log line that reads
 *    `read(path, { from?, to? })` plus its parameters and one that reads `[Function: read]`.
 *
 * It was called `hide` until 2026-09-14, which named the `enumerable: false` and not the purpose —
 * Xiaohu's catch. That flag is still load-bearing and still the reason for `defineProperty`: a
 * namespace must not appear to hold a tool that is really documentation, so `Object.keys(workers.weather)`
 * has to list tools only.
 *
 * `configurable: true` because this is called TWICE on one object, which it now is: a namespace
 * `loadTools` created is re-attached on every load (`buildTools` walks everything in `root`), and every
 * worker namespace on every catalogue push. Without it the second call throws
 * `Cannot redefine property: Symbol(Deno.customInspect)` and the mount takes the repl's tools with it.
 *
 * The WeakMap replaced a `.help` property on 2026-09-14, also Xiaohu's call and also right: a property
 * cannot document ITSELF, so the one mechanism that explains every other verb was learnable only from a
 * sentence of system-prompt prose. `help` is a verb now, with its own derived spec, and `help(help)`
 * answers "what is this" — and the surface no longer depends on whether a subject can carry a property.
 */
export function attachHelp(obj: object, render: () => string): void {
  Object.defineProperty(obj, INSPECT, { value: render, enumerable: false, configurable: true });
  helpText.set(obj, render);
}

/**
 * A spec rendered the way the agent reads every other tool: signature, description, one line per
 * parameter with its type and its own description.
 *
 * Extracted from `toolFn` so an in-code helper is documented in the SAME shape as an MCP tool. Before
 * this they were hand-written prose blobs — a second format for the same question, and one that could
 * not carry per-parameter documentation at all.
 */
/**
 * A memoising help renderer.
 *
 * `attachHelp` registers this LAZILY, so without a memo every `help(x)` re-concatenates the block.
 * This is the runtime half of the caching: the EXTRACTION is cached upstream (once per process for the
 * native verbs, per `path:mtime:size` for a mount) and this caches the rendering, so a repeated
 * `help(read)` does no work at all.
 *
 * A one-shot memo needs no invalidation, because the spec cannot change after the first read: `op:
 * "native"` is sent at SPAWN, before any exec exists to call `help`, so the fallback is never what gets
 * cached. A version counter was written for that case and then falsified — commenting the bump out left
 * every test green, which is the definition of dead code.
 *
 * Deliberately NOT inside `attachHelp`, which also renders namespaces whose contents change — `tools`
 * root lists what is currently mounted, and memoising that would freeze the list at its first read.
 */
export function specHelp(get: () => ToolSpec): () => string {
  let cached: string | undefined;
  return () => cached ??= renderSpec(get());
}

export function renderSpec(t: ToolSpec): string {
  const lines = [signature(t)];
  if (t.description) lines.push(`  ${t.description}`);
  const props = t.inputSchema?.properties ?? {};
  for (const [k, v] of Object.entries<Record<string, unknown>>(props)) {
    lines.push(`  ${k}: ${v.type ?? "any"}${v.description ? ` — ${v.description}` : ""}`);
  }
  // `@returns` and `@throws`, when the source declares them. Both are things the agent needs BEFORE it
  // writes the call: what the value is, and the condition that aborts instead of returning.
  if (t.returns) lines.push(`  returns: ${t.returns}`);
  if (t.throws) lines.push(`  throws: ${t.throws}`);
  return lines.join("\n");
}

/**
 * For a bridge tool whose result is a STRING. An MCP tool never is any more — `callTool` (../../mcp.ts)
 * returns `{ text, files, data? }`, and its `jsonOf` applies THIS rule to fill `data` — so this now serves
 * only a tool mounted in-process (the test fixtures). Keep the two rules in step. As written for MCP:
 *
 * MCP carries every result as **text**, so a server that returns a list has already
 * JSON-stringified it by the time it arrives. Handing that string to the agent means the
 * first line of every useful exec is `JSON.parse(...)` before it can `.filter()` — observed
 * costing a turn when the parse was forgotten. Undoing the encoding here restores what the
 * server actually returned.
 *
 * Text that is not JSON comes back untouched, which is the common case for prose-shaped
 * tools; a JSON scalar (`"42"`, `"true"`) is left as a string too, since a server emitting
 * plain text that happens to look like a number meant the text.
 */
function decode(text: unknown): unknown {
  if (typeof text !== "string") return text;
  const s = text.trim();
  if (!(s.startsWith("{") && s.endsWith("}")) && !(s.startsWith("[") && s.endsWith("]"))) {
    return text;
  }
  try {
    return JSON.parse(s);
  } catch {
    return text; // prose that merely opens with a brace
  }
}

export function toolFn(t: ToolSpec) {
  const fn = async (...args: unknown[]) => {
    // A lone plain object is kwargs (matches MCP + Python); else positional.
    const lone = args.length === 1 && args[0] !== null && typeof args[0] === "object" &&
      !Array.isArray(args[0]);
    const r = await call("/tool", {
      server: t.server,
      name: t.name,
      ...(lone ? { kwargs: args[0] } : { args }),
    });
    return decode(r.result);
  };
  attachHelp(fn, specHelp(() => t));
  return fn;
}
