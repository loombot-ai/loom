/**
 * How a tool result's METADATA reaches a model — one rendering, shared by every provider adapter.
 *
 * In the transcript a `role: "tool"` message carries its metadata as a FIELD, `meta`, beside `content`
 * (`worker/agent.ts` `repl_run`): `content` is the value and nothing else. It used to be the last TEXT
 * block of `content`, and every consumer then had to split them by position — a value that was itself
 * JSON ending in `}` ran straight into the metadata's `{`, a copied value dragged the metadata along,
 * and no screen could show the two differently.
 *
 * The wire still has to say it as TEXT, and this is why the separation is IN the text rather than only
 * in the block structure. Measured live on Bedrock 2026-09-25 (haiku-4-5 and opus-4-5, asked to quote a
 * tool result verbatim and mark part boundaries): two text blocks `alpha`, `bravo` came back as
 * `alphabravo`, "1 part" — the same answer as ONE block `alphabravo`; a `{json: {...}}` block came back
 * as its JSON glued straight onto the value. Separate blocks are concatenated with no separator before
 * the model sees them, so a block boundary alone would have left the ambiguity exactly where it was.
 * Hence ONE LINE, always last, always on its own line: `[meta] {"elapsed_ms":273,"procs_free":7}`.
 */

/** The label that opens the metadata line. Described to the model in the `repl_run` schema. */
const META_LABEL = "[meta]";

/** The metadata line for a tool message, or `undefined` when it carries none (every tool but the repl pair). */
export function metaLine(meta: unknown): string | undefined {
  if (!meta || typeof meta !== "object" || Array.isArray(meta)) return undefined;
  if (!Object.keys(meta).length) return undefined;
  return META_LABEL + " " + JSON.stringify(meta);
}

/**
 * `text` with the metadata line after it, on a line of its own — the string form, for a wire whose tool
 * message is a string (OpenAI-compatible). A value that is empty gets the line alone, with no blank
 * line above it.
 */
export function withMetaLine(text: string, meta: unknown): string {
  const line = metaLine(meta);
  if (!line) return text;
  return text ? text + "\n" + line : line;
}
