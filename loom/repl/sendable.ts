/**
 * What a file IS, decided by the file's own bytes — and what a model can be SENT of it.
 *
 * One home for this because two processes ask: the repl (`read()`, which turns the answer into lines or an
 * Attachment and throws at the call site) and the harness (`imageBlock`, the silent backstop against a part
 * written onto the wire by hand). A copy in each would let the two answers drift, and a drifting answer is
 * what produced the bug this module exists to prevent — a PDF sent as `image/png`, refused by the provider
 * with `Could not process image`, naming neither file nor cause.
 *
 * **THE TYPE IS DECIDED IN EXACTLY ONE PLACE** — `classify` below — and that is the property whose absence
 * caused that bug. Until 2026-10-18 this module answered the question twice: a boolean for "can a model be
 * sent this", and a decode each caller did for itself, with callers reading one as the other. `classify`'s
 * own comment carries the measurement that showed it.
 *
 * **The bytes decide, never the extension.** The extension is a claim by whoever named the file; the
 * provider validates the bytes. The three places a name IS trusted are named in `sniffDocument`, each with
 * what makes it safe.
 */

/**
 * THE TWO KINDS OF ATTACHMENT a payload can carry, and the two a provider's per-request cap names.
 *
 * One fact, spelled as a union type in SIX other places (`blocks.ts`, `attachment_cap.ts` three times,
 * `repl.ts`, and the `tooMany` signature below) with nothing making them agree: a third kind was eight
 * edits and no failure if one was missed, which is why they read this now. The TYPE is derived from the
 * list, so the annotation and the loop cannot disagree about what the list holds.
 */
export const ATTACHMENT_KINDS = ["image", "document"] as const;
export type AttachmentKind = (typeof ATTACHMENT_KINDS)[number];

/** THE SAME BYTES WITHOUT THE APP2 `MPF\0` SEGMENT - the marker that says a JPEG is a multi-picture file. */
export function withoutMpf(bytes: Uint8Array): Uint8Array {
  const out: number[] = [];
  let at = 0;
  while (at < bytes.length) {
    if (
      bytes[at] === 0xff && bytes[at + 1] === 0xe2 && at + 8 <= bytes.length &&
      bytes[at + 4] === 0x4d && bytes[at + 5] === 0x50 && bytes[at + 6] === 0x46 &&
      bytes[at + 7] === 0x00
    ) {
      const length = (bytes[at + 2] << 8) | bytes[at + 3];
      at += 2 + Math.max(length, 2);
      continue;
    }
    out.push(bytes[at]);
    at++;
  }
  return Uint8Array.from(out);
}

/**
 * **THE FIRST PICTURE OF A MULTI-PICTURE JPEG, AND NOTHING ELSE** (2026-11-28). An MPO is a JPEG whose main frame
 * is followed by more pictures; the marker that says so is an APP2 segment starting `MPF\0`, and its payload is
 * a table of offsets into the rest of the file. What a model wants is the main frame, so this returns the bytes
 * from SOI through that frame's EOI and drops everything after it.
 *
 * THE WALK IS THE ONE `isMpo` ALREADY DOES, continued past SOS: inside the entropy-coded data a `FF` is either a
 * stuffed zero (`FF 00`), a restart marker (`FF D0`-`FF D7`), or the end of the frame (`FF D9`). Anything else is
 * a file this function does not understand, and it returns the bytes UNCHANGED rather than cutting a picture in
 * half - a whole MPO some endpoints accept is better than a broken JPEG none of them do.
 */
export function singleFrameJpeg(bytes: Uint8Array): Uint8Array {
  let at = 2;
  while (at + 4 <= bytes.length) {
    if (bytes[at] !== 0xff) return bytes;
    const marker = bytes[at + 1];
    if (marker === 0xd9) return bytes;
    // A MARKER THAT CARRIES NO LENGTH IS TWO BYTES AND NOTHING ELSE (TEM `FF 01`, restart `FF D0`-`FF D7`).
    // Without this, `FF 01` was read as a segment whose length is the next two bytes - and the walk left the file.
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      at += 2;
      continue;
    }
    // **SOS IS CHECKED BEFORE ANY LENGTH IS READ** (2026-11-28, found by the test: the scan started inside the
    // header and ran past the frame's own EOI). A scan header is `FF DA` + its length + its payload, and the
    // entropy-coded data follows - there is nothing after the length to walk.
    if (marker === 0xda) {
      const sosLength = (bytes[at + 2] << 8) | bytes[at + 3];
      if (sosLength < 2) return bytes;
      let scan = at + 2 + sosLength;
      while (scan + 1 < bytes.length) {
        if (bytes[scan] === 0xff) {
          const next = bytes[scan + 1];
          if (next === 0x00 || (next >= 0xd0 && next <= 0xd7)) {
            scan += 2;
            continue;
          }
          if (next === 0xd9) {
            // **THE MPF SEGMENT GOES WITH THE PICTURES IT DESCRIBES** (2026-11-28): the marker is what makes an
            // endpoint call this file an MPO, and a first frame that still carries it is refused exactly as the whole
            // file was. Its payload is a table of offsets INTO the file, so it is meaningless once the rest is gone.
            return withoutMpf(bytes.slice(0, scan + 2));
          }
        }
        scan++;
      }
      return bytes;
    }
    const length = (bytes[at + 2] << 8) | bytes[at + 3];
    if (length < 2) return bytes;
    at += 2 + length;
  }
  return bytes;
}

/**
 * **IS THIS JPEG A MULTI-PICTURE FILE (MPO)?** (2026-11-28, from a real 400: "The declared image MIME type
 * (image/jpeg) does not match the actual image format (mpo)"). A phone camera writes several pictures into one
 * file - the main frame and its depth or HDR partners - and marks the file with an APP2 segment whose payload
 * starts `MPF\0`. The bytes are still a JPEG (the first frame is a complete one), which is why `sniffImage`
 * has always called it `image/jpeg` and why most endpoints accept it.
 *
 * THIS FUNCTION EXISTS BECAUSE SOME DO NOT. A provider that reads the MPF marker answers 400 and refuses the
 * whole turn, so the marker has to be found HERE, before a block is built, and the fix applied at the one place
 * that builds it (`imageBlock`, `../blocks.ts`).
 *
 * The walk is the JPEG segment walk and nothing more: SOI, then `FF <marker> <len>` segments until SOS. It stops
 * at the first non-`FF` byte rather than guessing, because a file this cannot read is a file that is not an MPO
 * as far as this harness is concerned.
 */
export function isMpo(bytes: Uint8Array): boolean {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return false;
  let at = 2;
  while (at + 4 <= bytes.length) {
    if (bytes[at] !== 0xff) return false;
    const marker = bytes[at + 1];
    // SOS (DA) and EOI (D9) end the header; a marker with no length (D0-D7, 01) is skipped.
    if (marker === 0xda || marker === 0xd9) return false;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      at += 2;
      continue;
    }
    const length = (bytes[at + 2] << 8) | bytes[at + 3];
    if (length < 2) return false;
    // APP2 + "MPF\0"
    if (
      marker === 0xe2 && length >= 8 && bytes[at + 4] === 0x4d && bytes[at + 5] === 0x50 &&
      bytes[at + 6] === 0x46 && bytes[at + 7] === 0x00
    ) return true;
    at += 2 + length;
  }
  return false;
}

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
 * **HOW EACH ONE IS RECOGNIZED — said here because this comment and the code disagreed until 2026-10-18.**
 * It used to stop at "the list is exactly Bedrock's", which reads as "all nine are recognized", while
 * `.html` returns null for every file that does not open like html (Xiaohu measured that on a real
 * `page.html`). Every entry is now accounted for:
 *
 *  - `pdf` — by the magic, `%PDF`.
 *  - `docx`/`xlsx` (one zip container) and `doc`/`xls` (the OLE compound-file magic) — by the magic, and
 *    then by the EXTENSION to say which of the two, because telling docx from xlsx means reading the
 *    archive's content types.
 *  - `html` — by the bytes, and it is the one entry NOT taken from the name: only a file whose opening
 *    bytes are a doctype or an `<html` tag is html. A `.html` that does not open that way returns null,
 *    DELIBERATELY: a `document` block asks the provider to PARSE the file as html, and a file that does
 *    not begin like html is one where being wrong costs a refused request with no path in the message.
 *    Nothing is refused for it either — bytes that decode are TEXT, and `classify` asks that question
 *    BEFORE it asks this one.
 *  - `csv`, `txt`, `md` — by the EXTENSION, the only place a name is trusted, because the three are
 *    indistinguishable plain text and being wrong about WHICH one it is costs nothing: all three travel
 *    as text either way (`PLAIN_TEXT_FORMATS`, and the decode). And this branch is only reached at all by
 *    bytes that do NOT decode, since a decodable one is already TEXT.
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
 * The extension decides which of the three a file is, exactly as `sniffDocument` says (the bytes of csv,
 * txt and md are indistinguishable, so there the name is all there is) — and `classify` folds the answer
 * into its second spelling of text, so a caller counting what a provider takes counts the same thing
 * `imageBlock` will build.
 */
export const PLAIN_TEXT_FORMATS: ReadonlySet<string> = new Set(["md", "txt"]);

// ── THE ONE DECISION ─────────────────────────────────────────────────────────────────────────────────

/** Which content block a file becomes on the wire. `text` is a file whose bytes a provider takes as text
 * but that is NOT readable as lines (see `classify`); `md` and `txt` are the two formats where that
 * happens (`PLAIN_TEXT_FORMATS`). */
export type BlockKind = "text" | "image" | "document";

/**
 * What a file's bytes ARE: text you can act on, a block a model reads, or nothing a model can be sent.
 *
 * **TWO SPELLINGS OF TEXT, deliberately, and a reader folds them once**: `"text"` when the bytes DECODE, so
 * the lines are available; `{ block: "text" }` when the bytes do not decode but the file still has to
 * travel as a text block, because a `document` block of that format is refused outright by an
 * OpenAI-compatible endpoint (`PLAIN_TEXT_FORMATS` says why). A caller that wants the wire block folds them
 * with `typeof kind === "string"`, which is what both of them do (`../blocks.ts` `imageBlock`, `repl.ts`
 * `#overLimit`).
 */
export type FileKind =
  | "text"
  | { block: BlockKind; format: string; media_type: string }
  | "unsendable";

/** A NUL byte in the first 8000 — git's heuristic, for git's reason: that is what "binary" means in
 * practice, and on its own it is steadier than a strict decode, which would take UTF-16 for UTF-8 and
 * hand back a numbered line per character. */
function hasNul(bytes: Uint8Array): boolean {
  return bytes.subarray(0, 8000).includes(0);
}

/** The byte-level half of the decode, exported for `edit` — whose refusal says WHICH of the two questions
 * failed ("a binary file" vs "not UTF-8 text"), and which must ask the same question the same way. */
export function nulInFirst8k(bytes: Uint8Array): boolean {
  return hasNul(bytes);
}

/**
 * Bytes that are a PDF, whatever a UTF-8 decode would make of them — the ONE magic a decode cannot see.
 *
 * `%PDF` is printable ASCII BY SPECIFICATION and an uncompressed PDF is legal, so a decoder calls one text
 * and the whole file would come back as numbered lines. That is not a corner case: a PDF is exactly what a
 * person hands a model when they mean "here is a document", and it is named in `read`'s own description as
 * something that comes back as an Attachment.
 *
 * Every other binary format is already answered by the two tests around it — a PNG and a JPEG hold bytes no
 * UTF-8 decoder accepts (0x89 and 0xFF), a GIF and a WEBP hold NULs — so this is the only one that has to
 * be added by name. What is deliberately NOT here is any extension, and any of md/txt/csv/html.
 */
function isPdf(bytes: Uint8Array): boolean {
  return bytes.length >= 4 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 &&
    bytes[3] === 0x46;
}

/**
 * The bytes as TEXT, or null when they are NOT text — the decode `classify` decides with AND the payload
 * `read` returns, one function so the two cannot disagree.
 *
 * LOSSLESSLY. A lossy decode IS mojibake, so a file that cannot be decoded byte-for-byte is not text
 * whatever a `.txt` extension claims, and the Attachment path answers for it instead. `ignoreBOM` KEEPS a
 * byte-order mark in the text: the default strips it, and a reader that then writes the text back (`edit`)
 * lost it.
 */
export function textOfBytes(bytes: Uint8Array): string | null {
  if (hasNul(bytes) || isPdf(bytes)) return null;
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return null;
  }
}

/**
 * WHAT THIS FILE IS — the ONE place that question is answered, for `read` (which turns the answer into
 * lines or an Attachment) and for `imageBlock` (which turns it into a content block). Anything else that
 * needs it asks this function; nothing infers one answer from another question's boolean.
 *
 * **Why it is one three-way call and not a boolean plus a decode.** Both of those used to be here, and the
 * two questions have different answers. Xiaohu measured it on 2026-10-18, by calling `sendableType` — the
 * boolean that is now gone — on ten files:
 *
 *     src.ts        sendableType -> false     a plain source file, NUL-free valid UTF-8
 *     page.html     sendableType -> false     and html IS in Bedrock's DocumentBlock.format list
 *     notes.md -> md      data.csv -> csv     doc.txt -> txt      plain.pdf -> pdf
 *
 * Its `false` means "not a type a model can be SENT", which is a different question from "is this text".
 * For `.ts` the first answer is right and the second is wrong, so a caller that read `false` as "not text"
 * classified every source file as an Attachment — and `.ts`, `.json` and `.html` are the three that say so,
 * because for them the name decides nothing and the decode decides everything.
 *
 * **The order of the three questions IS the design:**
 *
 *  1. the image MAGIC (four headers, 12 bytes) — never text, never a document;
 *  2. the DECODE — the bytes are text, WHATEVER the file is called. Nothing about their name is consulted,
 *     which is what makes a `.ts`, a `.json` and a `.html` come back as lines;
 *  3. the document sniff — reached only by bytes that are NOT text, so the name may be the only evidence
 *     there is left (a `.txt` holding invalid UTF-8 is still a document a model can be sent);
 *  4. nothing matched: `"unsendable"`.
 */
export function classify(bytes: Uint8Array, path: string): FileKind {
  const image = sniffImage(bytes);
  if (image) return { block: "image", format: image.slice("image/".length), media_type: image };
  if (textOfBytes(bytes) !== null) return "text";
  const doc = sniffDocument(bytes, path);
  if (doc) {
    return {
      block: PLAIN_TEXT_FORMATS.has(doc.format) ? "text" : "document",
      format: doc.format,
      media_type: doc.media_type,
    };
  }
  return "unsendable";
}

/**
 * What an agent is told when `classify` says no model can be sent this file: what the bytes look like, and
 * what would work instead. Its SILENT twin is `describeUnsendable` — the same first clause, and it goes to
 * an operator's log, because the harness backstop never answers the model (`../blocks.ts`).
 */
export function unsendableAdvice(bytes: Uint8Array): string {
  return `${describeUnsendable(bytes)}. A model can be sent an image (PNG, JPEG, GIF, WEBP) or a ` +
    `document (PDF, DOC/DOCX, XLS/XLSX); a file whose bytes ARE text — markdown, csv, html, source code — ` +
    `is read as text. Convert it first: a plot as PostScript or SVG needs rendering to PNG or PDF.`;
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
 * return, `read()`, a stdin or task attachment, a paste) inherits the refusal, naming the limit and the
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

/** "4.19 MB" — decimal megabytes, the unit providers state their limits in. Also loombot's upload refusal. */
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
/**
 * Why this file is past `limits`, as the end of a sentence — or null when it is within them.
 *
 * **It asks `classify` what the file is, and never guesses.** An image is held to the image limits (bytes,
 * then pixels); anything that would travel as a document or as a text BLOCK is held to the document
 * limits; a file that comes back as LINES is bounded by nothing the provider said, because no block is ever
 * built from it. Until 2026-10-18 this re-derived the type with `sniffDocument`, so a `.md` was measured
 * against a document limit it could never spend — one answer inferred from another question's rule, the
 * shape `classify` exists to remove.
 *
 * `path` is what the extension can say where the bytes cannot (`sniffDocument`).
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
  const kind = classify(bytes, path);
  if (typeof kind === "string") return null;
  if (kind.block === "image") {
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
  if (bytes.length > limits.document.bytes) {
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
  kinds: AttachmentKind[],
  limits: AttachmentLimits,
): string | null {
  for (const kind of ATTACHMENT_KINDS) {
    const n = kinds.filter((k) => k === kind).length;
    const max = limits[kind].perRequest;
    if (max !== null && n > max) {
      return `it carries ${n} ${kind}s, and ${limits.provider} takes at most ${max} per request` +
        (kind === "document" ? `. ${DOCUMENTS_AS_TEXT}` : "");
    }
  }
  return null;
}

/**
 * THE WAY OUT OF THE DOCUMENT CAP, said wherever loom refuses or drops a document (issue #6, follow-up to #2).
 *
 * **IT NAMES AN ENTRY THAT SHIPS, NOT A TOOL THE CONTAINER MAY NOT HAVE.** These sentences used to say
 * `pdftotext`, and a container has no `pdftotext`: in the run that filed the issue the model's own first
 * call was `which tesseract pdftotext python3`, and it found none of them — so the refusal named a way out
 * that did not exist, and the run went on cycling through attachments until its turn budget was gone. The
 * system library ships `reading-a-pdf`, whose module is pure Deno, so it works wherever loom does.
 *
 * ONE SPELLING, imported by the two notices (`providers/attachment_cap.ts`) and the refusal `repl.ts`
 * `#overCap` makes, so the instruction a model reads cannot differ by which door it hit.
 */
export const DOCUMENTS_AS_TEXT =
  "Read the files as TEXT instead of attaching them: the `reading-a-pdf` entry in the system library " +
  '(`loadTools("pdf", "<library>/reading-a-pdf/pdf.ts")`, then `await tools.pdf.pdfText(path)`) is pure ' +
  "Deno, needs nothing installed, and no per-request limit applies to text.";

/**
 * The limits THIS repl child was started under — sent by the harness on the init line (`hello.limits`,
 * `wire.ts` `connect`), the one channel a child's configuration arrives on — so `read()` refuses at the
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

/** What `setChildLimits` recorded. Only `read()` reads it, and only after `connect` has set it. */
export function childLimits(): AttachmentLimits {
  if (!CHILD_LIMITS) {
    throw new Error("repl child: attachment limits read before the init line set them");
  }
  return CHILD_LIMITS;
}
