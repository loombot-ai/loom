/**
 * A stored message's `content` as text: a string, or its blocks' text joined. ONE flattener where there were
 * four (TUI, `/prompt`, compactor, session label), each deciding alone what a new block type becomes —
 * which is how the label came to skip every message with an image. What an ATTACHMENT reads as stays each
 * renderer's choice, passed in; absent, it has no `text`, so it contributes nothing.
 */
type Block = { type?: string; text?: unknown; [k: string]: unknown };

interface Placeholders {
  /** What an image block reads as. Default: nothing. */
  image?: (b: Block) => string;
  /** What a document block (a pasted PDF) reads as. Default: nothing. */
  document?: (b: Block) => string;
  /** Between blocks. Default a newline. */
  join?: string;
}

export function contentText(content: unknown, p: Placeholders = {}): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((b: Block) =>
      b?.type === "image" && p.image
        ? p.image(b)
        : b?.type === "document" && p.document
        ? p.document(b)
        : String(b?.text ?? "")
    )
    .join(p.join ?? "\n");
}
