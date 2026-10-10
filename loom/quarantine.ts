/**
 * QUARANTINE: take the one block a provider refused out of the transcript, leaving a placeholder that
 * says so — the repair path for a poisoned history (`providers/rejection.ts` says why one is fatal).
 *
 * **It repairs a block that is ALREADY in a transcript, and that is all it is.** The block being fatal
 * is the reason to keep the SENDER from making one (`blocks.ts` `PLAIN_TEXT_FORMATS`, `openai.ts`
 * `documentNote`), and never a reason to send it: a quarantine rescues the conversation, not the turn
 * — one round trip is still spent, the model is told a placeholder stands where its file was, and the
 * bytes are gone from the model's reach. What reaches it is what nothing else could: a session file
 * an older loom wrote (resumed as it is — a document block for a `.md`, a name Bedrock rejects), a
 * format this endpoint has no part for, or a provider shape nobody has measured yet.
 *
 * Pure and in place: the caller (`worker/agent.ts`) archives what this returns BEFORE anything else
 * happens, so the original survives on disk, and tells the model in a harness notice. Undefined means
 * the culprit does not name something that exists — then nothing was changed and nothing may be.
 */
import type { Culprit } from "./providers/rejection.ts";
import type { ChatMessage } from "./providers/types.ts";

interface Quarantined {
  /** What was taken out, verbatim: a content block, a whole content, a reasoning object, a tool call. */
  original: unknown;
  /** A few words naming it, for the placeholder and the notice: "an image", "a tool call (t1)". */
  what: string;
}

/** The placeholder's text. `why` is the provider's refusal, cut short: it is a label, not a log. */
export function placeholder(what: string, why: string, archive: string): string {
  const said = why.length > 200 ? why.slice(0, 200) + "…" : why;
  return `[loom] ${what} was quarantined here: the provider refused the request because of it ` +
    `(${said}). The original is kept in ${archive}.`;
}

function describe(block: unknown): string {
  // deno-lint-ignore no-explicit-any
  const b = block as any;
  if (b?.type === "image") {
    return `an image (${b.media_type ?? "?"}, ${b.data?.length ?? 0} base64 chars)`;
  }
  if (b?.type === "document") return `a document (${b.name ?? b.format ?? "?"})`;
  if (b?.type === "text") return `a text block (${JSON.stringify(String(b.text).slice(0, 40))})`;
  return "a content block";
}

export function quarantine(
  transcript: ChatMessage[],
  c: Culprit,
  label: (what: string) => string,
): Quarantined | undefined {
  const m = transcript[c.index];
  // Never the system prompt: loom rebuilds it, and no refusal worth repairing is about it.
  if (!m || m.role === "system") return undefined;
  if (c.toolCallId !== undefined) {
    const calls: { id: string }[] = m.tool_calls ?? [];
    const k = calls.findIndex((t) => t.id === c.toolCallId);
    if (k < 0) return undefined;
    const what = `a tool call (${c.toolCallId})`;
    const [original] = calls.splice(k, 1);
    if (!calls.length) delete m.tool_calls;
    m.content = [m.content, label(what)].filter(Boolean).join("\n");
    return { original, what };
  }
  if (c.part === "reasoning") {
    if (!m.reasoning) return undefined;
    const original = m.reasoning;
    // Dropped, not replaced: reasoning has no text slot a placeholder could sit in (on Bedrock it is a
    // signed blob). The notice says it happened; the archive keeps it.
    delete m.reasoning;
    return { original, what: "the reasoning of an earlier turn" };
  }
  if (c.block !== undefined) {
    if (!Array.isArray(m.content) || c.block >= m.content.length) return undefined;
    const original = m.content[c.block];
    const what = describe(original);
    m.content[c.block] = { type: "text", text: label(what) };
    return { original, what };
  }
  const what = m.role === "assistant"
    ? "the text of an earlier turn"
    : m.role === "tool"
    ? "a tool result"
    : "a message";
  const original = m.content;
  m.content = label(what);
  return { original, what };
}
