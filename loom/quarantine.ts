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

/**
 * The placeholder's text. `why` is the provider's refusal, cut short: it is a label, not a log.
 *
 * **IT MUST NOT QUOTE THE REFUSAL, and that is not a matter of taste — measured 2026-11-29.** The
 * placeholder is REPLACED INTO the message the refusal was about, and every later request re-sends it.
 * A refusal whose own words name the content it objects to — an endpoint's "…the image_url data URL
 * must declare the real image format", or a body that echoes the offending value — therefore put the
 * trigger straight back into the next request, which was refused exactly as the first one was: the
 * quarantine ran, the retry failed, and the session stayed dead. The provider's words are in the
 * ARCHIVE (`worker/agent.ts` `#quarantine` records `rejection`) and in the model's notice, where they
 * are read and not re-sent; here they would be re-sent on every turn.
 */
export function placeholder(what: string, why: string, archive: string): string {
  void why;
  return `[loom] ${what} was quarantined here: the provider refused the request because of it, and ` +
    `the original is kept in ${archive}.`;
}

/**
 * A few words naming a block, for the placeholder and the notice: "an image", "the document paper.pdf".
 * Exported because the PERSON notice (`providers/rejection.ts` `repairNotice`) names the same thing,
 * and two spellings of "what went missing" would drift.
 *
 * **REASONING IS NAMED AS REASONING** (issue #6, follow-up to #3). A signature refusal's culprit is
 * `{part: "reasoning"}`, and the model's notice used to call every culprit an "attachment" — so a repair
 * that had taken out the THINKING of earlier turns told the model, and through it the person, that a file
 * had been set aside. The model passed that on as an attachment problem ("the harness set one attachment
 * aside"), a sentence about a thing that never happened: nothing was attached, and nothing a reader can
 * look at is missing. What went is the model's own reasoning, and that is what the line now says.
 */
export function describe(block: unknown): string {
  // deno-lint-ignore no-explicit-any
  const b = block as any;
  // WHAT A PERSON CALLS IT, and nothing else. The media type and the base64 length used to be here
  // (`an image (image/png, 149701 base64 chars)`) and that is a block type id and a byte count: this
  // line is re-sent with every request, so a reader meets it on every turn. A document keeps its
  // NAME, which is the person own word for the file rather than loom word for the block.
  if (b?.type === "image") return "an image";
  if (b?.type === "document") return b.name ? `the document ${b.name}` : "a document";
  if (b?.type === "text") return "a piece of text";
  return "a part of the message";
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
