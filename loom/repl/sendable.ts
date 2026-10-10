/**
 * What a model can be SENT, decided by the file's own bytes.
 *
 * One home for this because two processes ask: the repl (in `attach()`, which throws at the call site) and
 * the harness (as a silent backstop against a part written onto the wire by hand). A copy in each would let the two answers
 * drift, and a drifting answer is what produced the bug this module exists to prevent — a PDF sent as
 * `image/png`, refused by the provider with `Could not process image`, naming neither file nor cause.
 *
 * **The bytes decide, never the extension.** The extension is a claim by whoever named the file; the
 * provider validates the bytes. The one exception is noted where it is made.
 */

/** The four image types every major provider accepts, or "" if the bytes are not one of them. */
export function sniffImage(bytes: Uint8Array): string {
  const b = bytes;
  if (b.length < 12) return "";
  // PNG: 89 50 4E 47
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "image/png";
  // JPEG: FF D8 FF
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  // GIF: "GIF8"
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) return "image/gif";
  // WEBP: "RIFF" .... "WEBP"
  if (
    b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 &&
    b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50
  ) return "image/webp";
  return "";
}

/**
 * The document format a file is, or null if it is not one a model reads.
 *
 * The list is exactly Bedrock's `DocumentBlock.format` — pdf|csv|doc|docx|xls|xlsx|html|txt|md, verified
 * against the AWS API reference 2026-09-18. Anthropic and OpenAI accept PDFs too.
 *
 * **Bytes decide for the binary formats; the extension only where bytes CANNOT.** csv, txt and md are
 * indistinguishable plain text, so those three take the extension's word — and being wrong there is
 * harmless, since all three travel as text either way.
 */
export function sniffDocument(
  bytes: Uint8Array,
  path: string,
): { format: string; media_type: string } | null {
  const head = new TextDecoder("latin1").decode(bytes.slice(0, 512));
  if (head.startsWith("%PDF")) return { format: "pdf", media_type: "application/pdf" };
  const ext = (path.split(".").pop() ?? "").toLowerCase();
  // A zip container: docx/xlsx. Which one comes from the extension, because telling them apart means
  // reading the archive's content types.
  if (head.startsWith("PK")) {
    if (ext === "docx") {
      return {
        format: "docx",
        media_type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      };
    }
    if (ext === "xlsx") {
      return {
        format: "xlsx",
        media_type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      };
    }
    return null;
  }
  // Legacy Office: the OLE compound-file magic.
  if (bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0) {
    if (ext === "doc") return { format: "doc", media_type: "application/msword" };
    if (ext === "xls") return { format: "xls", media_type: "application/vnd.ms-excel" };
    return null;
  }
  if (/^\s*<(!doctype html|html)/i.test(head)) return { format: "html", media_type: "text/html" };
  if (ext === "csv") return { format: "csv", media_type: "text/csv" };
  if (ext === "md") return { format: "md", media_type: "text/markdown" };
  if (ext === "txt") return { format: "txt", media_type: "text/plain" };
  return null;
}

/**
 * The document formats that are PLAIN TEXT, and are therefore sent as a `text` block and never as a
 * `document` one (`../blocks.ts` `imageBlock`).
 *
 * **A `document` block is for formats that need PARSING; a `.md` is bytes the model reads as they are.**
 * Sending one as a document is not merely wasteful — the shape is Bedrock/Anthropic-native, and an
 * OpenAI-compatible endpoint refuses the whole REQUEST because of it: that turn, and every later one,
 * since the block rides in the history (measured 2026-10-03/05: `Only text and image_url are
 * supported.`, with no `param` and no path, and a session nothing could rescue — `../providers/README.md`).
 *
 * Only md and txt, which is what "plain text" means here. csv, html and the Office formats keep the
 * document block wherever the provider has one; where it does not, the ADAPTER says the attachment is
 * unavailable rather than sending a part that will be refused (`providers/openai.ts` `documentNote`).
 *
 * The extension decides, exactly as `sniffDocument` says (the bytes of csv, txt and md are
 * indistinguishable, so there the name is all there is), and the answer is shared with `blockKind`,
 * so a caller counting what a provider takes counts the same
 * thing `imageBlock` will build.
 */
export const PLAIN_TEXT_FORMATS: ReadonlySet<string> = new Set(["md", "txt"]);

/** Whether this file can be sent at all — the question `attach()` asks before making an Attachment. */
export function sendableType(bytes: Uint8Array, path: string): boolean {
  return sniffImage(bytes) !== "" || sniffDocument(bytes, path) !== null;
}

/**
 * What an unsendable file appears to be, for an error a person can act on.
 *
 * "not an image" leaves someone guessing; "it looks like PostScript" tells them to render it. Only the
 * formats somebody plausibly tries to send as a figure.
 */
export function describeUnsendable(bytes: Uint8Array): string {
  const head = new TextDecoder("latin1").decode(bytes.slice(0, 16));
  if (head.startsWith("%!PS")) return "it looks like PostScript (.ps/.eps)";
  if (head.startsWith("<svg") || head.includes("<?xml")) return "it looks like SVG or XML";
  if (head.startsWith("PK")) {
    return "it looks like a zip archive, or an Office file with the wrong name";
  }
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) return "it looks like gzip-compressed data";
  if (bytes.length === 0) return "the file is empty";
  return "its bytes are not a format a model can read";
}

/**
 * A PROVIDER'S ATTACHMENT LIMITS: what it accepts in one image block, one document block, and one REQUEST.
 *
 * **Why the per-block limits are refused BEFORE a block exists** (2026-09-25): a block the provider rejects
 * is already in the transcript, so every later request re-sends it and fails the same way — a poisoned
 * history that no message can rescue. So `imageBlock` refuses past these and every entry point (a repl
 * return, `attach()`, a stdin or task attachment, a paste) inherits the refusal, naming the limit and the
 * provider. Declared per provider in `../providers/attachment_limits.ts`, with where each number comes from.
 *
 * **The COUNTS are per REQUEST, not per message, and that is measured, not read** (2026-09-25, live
 * against claude-haiku-4-5 — the table is in `../providers/attachment_limits.ts`). Six documents spread
 * over four messages is refused exactly as six in one message is, so every request re-sends them and the
 * conversation is dead for good. A per-message count cannot bound a transcript: attachments ACCUMULATE.
 * So a count here bounds the whole REQUEST, one payload's worth of it is only a lower bound (`tooMany`),
 * and the binding check is the adapter's, where the transcript becomes a request.
 */
export interface AttachmentLimits {
  /** Who says so, as a person reads it: "Bedrock". */
  provider: string;
  image: {
    /** Largest image FILE, in bytes (the raw file, before base64). */
    bytes: number;
    /** Longest side in pixels, or null when the provider resizes rather than refuses. */
    side: number | null;
    /** Most images in one REQUEST — the whole transcript — or null for no measured limit. */
    perRequest: number | null;
  };
  document: {
    /** Largest document FILE, in bytes. */
    bytes: number;
    /** Most documents in one REQUEST — the whole transcript — or null for no measured limit. */
    perRequest: number | null;
  };
  /**
   * One MEDIA budget per REQUEST that images and document PAGES share, or null/absent for none measured —
   * Bedrock's "Too much media: N document pages + M images > 100" (`../providers/attachment_limits.ts`).
   */
  mediaPerRequest?: number | null;
}

/** "4.19 MB" — decimal megabytes, the unit providers state their limits in. Also loomd's upload refusal. */
export function mb(n: number): string {
  return (n / 1e6).toFixed(2).replace(/[.]?0+$/, "") + " MB";
}

/**
 * An image's width and height, read from its HEADER — or null when the header cannot be parsed.
 *
 * Only the four types `sniffImage` accepts: PNG (IHDR), GIF (logical screen), JPEG (the first SOFn marker)
 * and WebP (VP8, VP8L or VP8X). Nothing is decoded; each is a few bytes at a known offset.
 */
export function imageSize(bytes: Uint8Array): { width: number; height: number } | null {
  const b = bytes;
  const type = sniffImage(b);
  const be16 = (i: number) => (b[i] << 8) | b[i + 1];
  const le16 = (i: number) => b[i] | (b[i + 1] << 8);
  const le24 = (i: number) => b[i] | (b[i + 1] << 8) | (b[i + 2] << 16);
  if (type === "image/png") {
    if (b.length < 24) return null;
    const be32 = (i: number) =>
      ((b[i] << 24) >>> 0) + ((b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]);
    return { width: be32(16), height: be32(20) };
  }
  if (type === "image/gif") return b.length < 10 ? null : { width: le16(6), height: le16(8) };
  if (type === "image/jpeg") {
    // Walk the marker segments from after SOI. SOF0..SOF15 carry the frame size, except C4 (DHT), C8
    // (reserved) and CC (DAC), which share the range.
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) return null;
      const m = b[i + 1];
      if (m === 0xff) {
        i++;
        continue;
      }
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
        return { width: be16(i + 7), height: be16(i + 5) };
      }
      // Markers with no length: TEM and RST0..7.
      if (m === 0x01 || (m >= 0xd0 && m <= 0xd7)) {
        i += 2;
        continue;
      }
      i += 2 + be16(i + 2);
    }
    return null;
  }
  if (type === "image/webp") {
    if (b.length < 30) return null;
    const chunk = String.fromCharCode(b[12], b[13], b[14], b[15]);
    if (chunk === "VP8 ") return { width: le16(26) & 0x3fff, height: le16(28) & 0x3fff };
    if (chunk === "VP8L") {
      const bits = b[21] | (b[22] << 8) | (b[23] << 16) | (b[24] << 24);
      return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
    }
    if (chunk === "VP8X") return { width: le24(24) + 1, height: le24(27) + 1 };
    return null;
  }
  return null;
}

/**
 * Why this file is past `limits`, as the end of a sentence — or null when it is within them. An image is
 * held to the image limits (bytes, then pixels), a document to the document limits; anything else is not
 * a block at all and is someone else's refusal. `path` only names the file type where bytes cannot
 * (`sniffDocument`).
 *
 * An image whose header will not parse is refused when there IS a side limit: its size cannot be proved,
 * and a wrong guess poisons the conversation.
 */
export function pastLimits(
  bytes: Uint8Array,
  limits: AttachmentLimits,
  path = "",
): string | null {
  const fix = "scale it down first";
  if (sniffImage(bytes)) {
    const l = limits.image;
    if (bytes.length > l.bytes) {
      return `it is ${mb(bytes.length)}, and ${limits.provider} takes at most ${
        mb(l.bytes)
      } per image — ${fix}`;
    }
    if (l.side === null) return null;
    const size = imageSize(bytes);
    if (!size) {
      return `its dimensions cannot be read from its header, and ${limits.provider} takes at most ${l.side} px per side`;
    }
    if (size.width > l.side || size.height > l.side) {
      return `it is ${size.width}×${size.height} px, and ${limits.provider} takes at most ${l.side} px per side — ${fix}`;
    }
    return null;
  }
  if (sniffDocument(bytes, path) && bytes.length > limits.document.bytes) {
    return `it is ${mb(bytes.length)}, and ${limits.provider} takes at most ${
      mb(limits.document.bytes)
    } per ` +
      "document — split or compress it first";
  }
  return null;
}

/**
 * Why ONE payload's attachments are already too many for the provider — `kinds` is each attachment's
 * block type, in order — or null. Separate from `--max-inline-imgs`, which is loom's own budget: this is
 * the provider's, and past it the request is rejected (Bedrock: 5 documents, 100 images).
 *
 * **A LOWER BOUND, not the check.** The limit is per REQUEST and a request re-sends the whole transcript,
 * so a payload that fits on its own can still push the conversation past the cap. This catches the payload
 * that cannot fit whatever else is there; the request-wide check is the adapter's.
 */
export function tooMany(
  kinds: ("image" | "document")[],
  limits: AttachmentLimits,
): string | null {
  for (const kind of ["image", "document"] as const) {
    const n = kinds.filter((k) => k === kind).length;
    const max = limits[kind].perRequest;
    if (max !== null && n > max) {
      return `it carries ${n} ${kind}s, and ${limits.provider} takes at most ${max} per request`;
    }
  }
  return null;
}

/**
 * The block a file would become — the same sniff `imageBlock` makes — or null.
 *
 * `text` is a PLAIN-TEXT file (`PLAIN_TEXT_FORMATS`), which travels as a text block: a caller counting
 * what the PROVIDER takes must not count it as a document (`repl.ts` `#overLimit`).
 */
export function blockKind(bytes: Uint8Array, path: string): "image" | "document" | "text" | null {
  if (sniffImage(bytes)) return "image";
  const doc = sniffDocument(bytes, path);
  if (!doc) return null;
  return PLAIN_TEXT_FORMATS.has(doc.format) ? "text" : "document";
}

/**
 * The limits THIS repl child was started under — sent by the harness on the init line (`hello.limits`,
 * `wire.ts` `connect`), the one channel a child's configuration arrives on — so `attach()` refuses at the
 * CALL SITE, where the agent can act on it. REQUIRED: every provider declares limits and the harness
 * always sends them, so an init line without them is a broken harness, and the child refuses to start
 * (`setChildLimits` throws inside `connect`) rather than run with no call-site check.
 */
let CHILD_LIMITS: AttachmentLimits | undefined;

/** Record the init line's limits. THROWS when they are not shaped like limits: the wire is the one place a
 * child's configuration can arrive malformed, so it is checked here. */
export function setChildLimits(l: unknown): void {
  const o = l as AttachmentLimits | null | undefined;
  if (
    typeof o?.provider !== "string" || typeof o?.image?.bytes !== "number" ||
    typeof o?.document?.bytes !== "number"
  ) {
    throw new Error(
      `repl child: the init line carries no attachment limits (limits: ${JSON.stringify(l)}) — ` +
        "the harness sends its provider's on every spawn",
    );
  }
  CHILD_LIMITS = o;
}

/** What `setChildLimits` recorded. Only `attach()` reads it, and only after `connect` has set it. */
export function childLimits(): AttachmentLimits {
  if (!CHILD_LIMITS) {
    throw new Error("repl child: attachment limits read before the init line set them");
  }
  return CHILD_LIMITS;
}
