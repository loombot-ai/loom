/**
 * How many tokens a transcript will cost, BEFORE a provider has said — the resume estimate, and the
 * stand-in after a compaction swap (`worker/agent.ts` `#contextTokens`).
 *
 * Text is four characters a token, as it always was. What this adds is that an IMAGE or a DOCUMENT is not
 * text: it travels as base64, and at four characters a token a 4.4 MB PNG read as ~1.1M tokens — past
 * HARD of a 200K window — so a resumed conversation compacted its history away before its first call
 * (measured, `tests/poisoned_history_test.ts`). A model is billed for an image by its PIXELS, not its
 * bytes.
 *
 * WHERE THE NUMBERS COME FROM (provider documentation, not measurement):
 *
 *   image      Anthropic, "Vision — calculate image costs" (the same models on Bedrock): tokens =
 *              width * height / 750, and an image past ~1.15 megapixels is scaled down first, so one
 *              image costs at most ~1,600 tokens. OpenAI's tiling (85 + 170 per 512px tile, high detail)
 *              lands in the same range for the same pictures; loom uses Anthropic's, the larger cap.
 *              Dimensions are read from the header (PNG, GIF, JPEG, WebP); when they cannot be, the
 *              image is costed at the cap — the documented worst case, never the base64 length.
 *   PDF        Anthropic, "PDF support": each page is sent as text AND an image, "typically 1,500-3,000
 *              tokens per page". Costed at 3,000 a page, pages counted from the file's /Type /Page
 *              objects; a PDF whose pages cannot be counted is costed as one.
 *   other      a text document (txt/md/csv/html) is its decoded text, four characters a token; a
 *   documents  zipped one (docx/xlsx) likewise by its decoded bytes, which over-counts — the safe side.
 */
import { decodeBase64 } from "@std/encoding/base64";
import type { ChatMessage } from "./providers/types.ts";

const CHARS_PER_TOKEN = 4;
/** Anthropic's documented ceiling for one image after its resize. */
export const IMAGE_TOKENS_MAX = 1_600;
export const PDF_TOKENS_PER_PAGE = 3_000;

/** Width and height from an image's own header, or undefined when the format is not one read here. */
export function imageSize(bytes: Uint8Array): [number, number] | undefined {
  const b = bytes;
  const u16be = (o: number) => (b[o] << 8) | b[o + 1];
  const u16le = (o: number) => b[o] | (b[o + 1] << 8);
  const u32be = (o: number) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
  if (b.length >= 24 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) {
    return [u32be(16), u32be(20)];
  }
  if (b.length >= 10 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) {
    return [u16le(6), u16le(8)];
  }
  if (b.length >= 30 && b[0] === 0x52 && b[1] === 0x49 && b[8] === 0x57 && b[9] === 0x45) {
    const kind = String.fromCharCode(b[12], b[13], b[14], b[15]);
    if (kind === "VP8X") {
      return [
        1 + (b[24] | (b[25] << 8) | (b[26] << 16)),
        1 + (b[27] | (b[28] << 8) | (b[29] << 16)),
      ];
    }
    if (kind === "VP8L") {
      const v = b[21] | (b[22] << 8) | (b[23] << 16) | (b[24] << 24);
      return [1 + (v & 0x3fff), 1 + ((v >> 14) & 0x3fff)];
    }
    if (kind === "VP8 ") return [u16le(26) & 0x3fff, u16le(28) & 0x3fff];
    return undefined;
  }
  if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8) {
    // JPEG: walk the segments to the first start-of-frame (SOF0..SOF15 bar DHT/JPG/DAC).
    let o = 2;
    while (o + 9 < b.length) {
      if (b[o] !== 0xff) return undefined;
      const marker = b[o + 1];
      if (
        marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc
      ) {
        return [u16be(o + 7), u16be(o + 5)];
      }
      o += 2 + u16be(o + 2);
    }
  }
  return undefined;
}

/** Tokens for one image block: width*height/750, capped; the cap when the size cannot be read. */
export function imageTokens(data: string): number {
  // The header is in the first few KB (a JPEG's SOF may follow EXIF, so take 64 KB of it).
  let size: [number, number] | undefined;
  try {
    size = imageSize(decodeBase64(data.slice(0, 87_384)));
  } catch {
    size = undefined;
  }
  if (!size || !size[0] || !size[1]) return IMAGE_TOKENS_MAX;
  return Math.min(IMAGE_TOKENS_MAX, Math.ceil((size[0] * size[1]) / 750));
}

/** Tokens for one document block. */
export function documentTokens(
  block: { format?: string; media_type?: string; data?: string },
): number {
  let bytes: Uint8Array;
  try {
    bytes = decodeBase64(block.data ?? "");
  } catch {
    return Math.ceil((block.data?.length ?? 0) / CHARS_PER_TOKEN);
  }
  const pdf = block.format === "pdf" || block.media_type === "application/pdf";
  if (pdf) return (pdfPages(bytes) ?? 1) * PDF_TOKENS_PER_PAGE;
  return Math.ceil(bytes.length / CHARS_PER_TOKEN);
}

/**
 * A PDF's page count from its `/Type /Page` objects, or undefined when none can be seen. Undefined is
 * common, not exotic: a PDF 1.5+ may keep its page objects inside compressed object streams, where this
 * does not look. Each caller decides what an uncounted PDF costs — the estimate one page, the attachment
 * cap (`providers/attachment_cap.ts`) the whole media budget.
 */
export function pdfPages(bytes: Uint8Array): number | undefined {
  const text = new TextDecoder("latin1").decode(bytes);
  const pages = (text.match(/\/Type\s*\/Page(?![s\w])/g) ?? []).length;
  return pages || undefined;
}

/** The whole transcript's estimated tokens: text by characters, images and documents by their real cost. */
export function estimateTokens(messages: ChatMessage[]): number {
  let media = 0;
  const text = JSON.stringify(messages, (_key, v) => {
    if (v && typeof v === "object" && typeof v.data === "string") {
      if (v.type === "image") {
        media += imageTokens(v.data);
        return { ...v, data: "" };
      }
      if (v.type === "document") {
        media += documentTokens(v);
        return { ...v, data: "" };
      }
    }
    return v;
  });
  return Math.floor(text.length / CHARS_PER_TOKEN) + media;
}
