/**
 * A REFUSED REQUEST, REWRITTEN AS TEXT — the one repair for a poisoned history (`providers/rejection.ts`
 * says why a request refused as INVALID poisons every later one: the history is re-sent).
 *
 * **What it rewrites is what the refused request ADDED, and nothing has to be located.** Every assistant
 * message in a transcript is the answer to a request that was ACCEPTED, and that request's input was
 * everything before it. So the last assistant turn is where "never sent before" begins: the turn itself
 * (its text, reasoning and tool calls), the results of its calls, and whatever was queued after it (a
 * person's message, an attachment). A refusal right after that was added is, in every refusal measured in
 * the wild but one (below), about something in it. `sinceAccepted` finds that point in ANY transcript — a
 * resumed one too — so there is no watermark to keep.
 *
 * **Rewritten as TEXT, which is valid by construction.** A tool call becomes a line in the assistant's
 * text saying what it called; its result becomes a user message saying what came back; an attachment
 * becomes a line saying what it was; reasoning (on Bedrock a signed blob bound to the content before it)
 * is dropped. What remains is text alone, nothing to pair, nothing to decode, nothing blank. Roles do NOT
 * alternate afterwards: a result becomes a user message, so a rewrite leaves several user messages in a
 * row (user,user,user on Converse and Anthropic; tool,tool,user on OpenAI). That is accepted because the
 * APIs take consecutive user messages — measured on Converse (`haiku-4-5`, 2026-12-19), not on the other
 * two. Also measured there: the dotted tool name of the WebArena runs refused as stored and accepted once
 * rewritten; a structured pair before a rewritten turn accepted.
 *
 * The bytes are not lost — the agent writes the originals to an archive before this runs, and the model
 * is told where — but what the MODEL sees is: after a rewrite it sees a description where a picture, a
 * document or a structured tool call was, for the rest of the session (`describeLoss` is what both
 * notices say). That is the price of never having to know which block the provider meant.
 *
 * **A provider or model switched mid-session** breaks the premise that every earlier turn was accepted:
 * they were accepted by a DIFFERENT one. The delta rewrite then usually changes the wrong thing, the
 * refusal repeats, and the whole-history rewrite is what cures it.
 *
 * **The one measured refusal it does not cure from the delta** is a signed thinking block whose PREFIX
 * moved (issue #3): the stale signatures sit in older turns. Prevented at compaction (`compact.ts`
 * `applyCompaction` drops the kept tail's reasoning), and otherwise cured by the second, wider rewrite the
 * agent makes when the first did not help: from index 1, the whole history (`worker/agent.ts` `#repair`).
 */

import type { ChatMessage } from "./providers/types.ts";
import { metaLine } from "./providers/tool_meta.ts";
import { harnessMessage } from "./provenance.ts";

/**
 * Where what the refused request added BEGINS: the last assistant turn — the answer to an accepted
 * request, never itself sent — or 1 when there is none yet (0 is the system prompt, which loom rebuilds
 * and which no rewrite touches).
 */
export function sinceAccepted(transcript: readonly ChatMessage[]): number {
  for (let i = transcript.length - 1; i > 0; i--) {
    if (transcript[i].role === "assistant") return i;
  }
  return 1;
}

/**
 * Every message from `from` on that is not already plain text, rewritten — `[index, message]` pairs, the
 * transcript untouched. Empty when there is nothing to rewrite, which is the signal that a rewrite
 * cannot help: a repair that changes nothing is no repair (the WebArena loop was exactly that — a
 * placeholder swapped for a placeholder, 5,347 times, each counted a success).
 */
export function rewrites(
  transcript: readonly ChatMessage[],
  from: number,
): [number, ChatMessage][] {
  const out: [number, ChatMessage][] = [];
  for (let i = Math.max(1, from); i < transcript.length; i++) {
    const m = asText(transcript[i]);
    if (m) out.push([i, m]);
  }
  return out;
}

/** One message as text alone, or undefined when it already is. Never the system prompt. */
export function asText(m: ChatMessage): ChatMessage | undefined {
  if (m.role === "assistant") {
    const calls: Record<string, unknown>[] = m.tool_calls ?? [];
    const plain = typeof m.content === "string" || m.content == null;
    if (!calls.length && !m.reasoning && plain && (m.content ?? "").trim()) return undefined;
    const { tool_calls: _calls, reasoning: _reasoning, ...rest } = m;
    const lines = [flat(m.content), ...calls.map(callLine)].filter(Boolean);
    return { ...rest, content: lines.join("\n") || "[loom] (this turn had no text)" };
  }
  if (m.role === "tool") {
    const { tool_call_id: _id, name: _name, meta: _meta, ...rest } = m;
    const body = [flat(m.content), metaLine(m.meta)].filter(Boolean).join("\n");
    return {
      ...rest,
      ...harnessMessage(
        { kind: "refused-turn" },
        "user",
        `[loom] the result of ${m.name ?? "a tool call"} (${m.tool_call_id ?? "?"}):\n` +
          (body || "(empty)"),
      ),
    };
  }
  if (m.role === "user") {
    if (typeof m.content === "string" && m.content.trim()) return undefined;
    if (
      Array.isArray(m.content) && m.content.length &&
      m.content.every((b) => b?.type === "text" && typeof b.text === "string" && b.text.trim())
    ) return undefined;
    return { ...m, content: flat(m.content) || "[loom] (an empty message)" };
  }
  return undefined;
}

/**
 * What the model sees in place of the structure `originals` had, as a phrase: "a description in place of
 * 2 attachments and 1 tool call (with its result)". Counted over the ORIGINAL messages a rewrite replaced.
 */
export function describeLoss(originals: readonly ChatMessage[]): string {
  let attachments = 0;
  let calls = 0;
  let reasoning = 0;
  for (const m of originals) {
    if (Array.isArray(m.content)) {
      attachments += m.content.filter((b) => b && b.type !== "text").length;
    }
    calls += (m.role === "assistant" && m.tool_calls?.length) || 0;
    if (m.reasoning) reasoning++;
  }
  const n = (k: number, one: string, many: string) => `${k} ${k === 1 ? one : many}`;
  const parts = [
    ...(attachments ? [n(attachments, "attachment", "attachments")] : []),
    ...(calls ? [n(calls, "tool call (with its result)", "tool calls (with their results)")] : []),
  ];
  if (parts.length) return `a description in place of ${parts.join(" and ")}`;
  if (reasoning) return "the same text, without its reasoning";
  return "the same text";
}

/** The most of a provider's sentence any notice carries; the full text is in the archive. */
export const QUOTE_MAX = 500;

/**
 * The provider's words as a notice QUOTES them: in quotation marks, as theirs, and capped at `QUOTE_MAX`
 * characters. The notice stays in the history and is re-sent with every later request, and an
 * OpenAI-compatible proxy (LiteLLM, vLLM) can echo long fragments of the request — page text included —
 * in its error, which would then ride under a `[loom]` label. The archive keeps the whole sentence.
 */
export function quoteProvider(message: string): string {
  const s = String(message ?? "");
  if (s.length <= QUOTE_MAX) return `"${s}"`;
  return `"${
    s.slice(0, QUOTE_MAX)
  }…" (the first ${QUOTE_MAX} of ${s.length} characters; the full text is in the archive)`;
}

/** A tool call as the line that records it: the name the model used and the arguments it sent. */
function callLine(c: Record<string, unknown>): string {
  // deno-lint-ignore no-explicit-any
  const f = (c.function ?? c) as any;
  const args = typeof f.arguments === "string" ? f.arguments : JSON.stringify(f.arguments ?? {});
  return `[loom] you called ${f.name ?? "a tool"} (${c.id ?? "?"}) with ${args || "{}"}`;
}

/** A message's content as one string: text kept verbatim (blank text dropped), every other block named. */
function flat(content: unknown): string {
  if (typeof content === "string") return content.trim() ? content : "";
  if (!Array.isArray(content)) return "";
  return content.map((b) => {
    if (b?.type === "text") return typeof b.text === "string" && b.text.trim() ? b.text : "";
    return `[loom] ${what(b)} was here`;
  }).filter(Boolean).join("\n");
}

/** What a person calls a block that is not text — with its size, the thing a refusal is usually about. */
function what(b: Record<string, unknown> | undefined): string {
  const size = typeof b?.data === "string"
    ? `, ${Math.round((b.data.length * 3) / 4 / 1024)} KB`
    : "";
  if (b?.type === "image") return `an image (${b.media_type ?? "?"}${size})`;
  if (b?.type === "document") return `the document ${b.name ?? "?"} (${b.format ?? "?"}${size})`;
  return `a ${b?.type ?? "non-text"} block`;
}
