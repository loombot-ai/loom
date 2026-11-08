// PASTED FILES: the staging area between a paste in loombot's composer and the message that carries it
// (tracking:images-attach-in-markdown-out, build step 3).
//
// **THE UPLOAD HAPPENS AT THE SEND** (2026-10-22, card t20261022-030939-c6a3), one POST per attachment, and it
// used to happen at the PASTE so that a refusal sat next to the paste that caused it. That cost more than it
// bought: an image a person pasted and did not send was a file on this machine belonging to no message at all,
// and the draft kept a POINTER to it, so a refresh restored a chip that could only re-GET a path (Xiaohu's
// report). Now the draft holds the bytes IN THE BROWSER (`client/draft.js`) and nothing reaches this machine
// until somebody has decided to send it — which also means these refusals are SAID AT THE SEND, in this
// module's words, because at the paste there is no server to ask.
//
// The bytes go to `<run>/uploads/`, which is STAGING only: the sent message stores the image as a BLOCK in the
// transcript (`imageBlock`, through `inputOf`), so the file is removed once that block exists. A page keeps the
// upload's id until its `sent`, and no longer.
//
// **The BYTES decide** what a paste is, never the name or the browser's content-type: an image (the four
// every provider takes) or a PDF, and anything else is refused here, visibly, naming what it looks like.
// A text file is refused on purpose even though a model can read one as a document: pasted text belongs
// in the text box, and a .txt chip would hide the words from the person who sent them.
import { join } from "@std/path";
import {
  type AttachmentLimits,
  describeUnsendable,
  mb,
  pastLimits,
  sniffImage,
} from "../loom/repl/sendable.ts";
import { type FileBlock, inputOf } from "../loom/blocks.ts";

/**
 * The largest file a paste may be at all: the larger of the provider's image and document limits
 * (`Provider.attachmentLimits`) — a PRE-check, so a huge drop is refused before it is buffered. The exact
 * limit for what the bytes turn out to be (per image, per document) is `pastLimits`, the same check
 * `imageBlock` makes, so the composer refuses at the paste rather than the send.
 */
export function uploadCap(limits: AttachmentLimits): number {
  return Math.max(limits.image.bytes, limits.document.bytes);
}

/** What a paste became: a chip's worth of facts, or the reason it was refused. */
type Upload =
  | { ok: true; id: string; kind: "image" | "pdf"; name: string; size: number }
  | { ok: false; error: string };

/** Where a run's pasted files wait for their send. Under the run, which is already inside the read scope. */
function uploadsDir(runDir: string): string {
  return join(runDir, "uploads");
}

/** An upload id is ours only in this exact shape — a uuid and the extension its bytes sniffed as — so no id names a path anywhere else. */
const ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}[.](png|jpg|gif|webp|pdf)$/;

/** The file an upload id names, or null when the id is not one this module could have made. */
export function uploadPath(runDir: string, id: unknown): string | null {
  return typeof id === "string" && ID.test(id) ? join(uploadsDir(runDir), id) : null;
}

/** The refusal for a file past the upload cap, naming the provider whose limit it is. */
export function tooBig(
  label: string,
  size: number,
  limits: AttachmentLimits,
  /** The size is a LOWER bound: the read stopped at the cap, so the whole file was never counted. */
  atLeast = false,
): string {
  return `${label} was not attached: it is ${atLeast ? "more than " : ""}${
    mb(size)
  }, and ${limits.provider} takes ` +
    `at most ${mb(uploadCap(limits))} per file — scale it down first`;
}

/** Sniff, cap, and stage one pasted file. Refusals are the words the composer shows. */
export function saveUpload(
  runDir: string,
  bytes: Uint8Array,
  name: string,
  limits: AttachmentLimits,
): Upload {
  const label = name || "the pasted file";
  const cap = uploadCap(limits);
  if (bytes.length > cap) return { ok: false, error: tooBig(label, bytes.length, limits) };
  const img = sniffImage(bytes);
  const pdf = !img && new TextDecoder("latin1").decode(bytes.slice(0, 5)).startsWith("%PDF");
  if (!img && !pdf) {
    return {
      ok: false,
      error:
        `${label} was not attached: a paste must be an image (PNG, JPEG, GIF, WebP) or a PDF, and ${
          describeUnsendable(bytes)
        }`,
    };
  }
  // The provider's limit for what this IS (an image's bytes and pixels, a document's bytes), from the same
  // declaration `imageBlock` enforces: refused at the PASTE.
  const past = pastLimits(bytes, limits, pdf ? "paste.pdf" : "");
  if (past) return { ok: false, error: `${label} was not attached: ${past}` };
  const ext = pdf ? "pdf" : img === "image/jpeg" ? "jpg" : img.slice("image/".length);
  const id = `${crypto.randomUUID()}.${ext}`;
  Deno.mkdirSync(uploadsDir(runDir), { recursive: true });
  Deno.writeFileSync(join(uploadsDir(runDir), id), bytes);
  return { ok: true, id, kind: pdf ? "pdf" : "image", name: label, size: bytes.length };
}

/**
 * A composer send's text and upload ids as ONE input message's text and blocks — through `inputOf`, the
 * same function a `stdin` or a task goes through, so the cap (`--max-inline-imgs`, one budget), the scope
 * rule (the uploads dir is the only read root) and the byte sniff cannot differ from those hops.
 *
 * THROWS, naming why, and nothing is sent: the page puts the message back in the composer with the reason.
 * On success the staged files are removed, because the transcript now holds the bytes.
 */
export function pastedInput(
  runDir: string,
  text: string,
  ids: unknown[],
  cap: number,
  log: { writeLine(l: string): void },
  limits: AttachmentLimits,
): { text: string; blocks: FileBlock[] } {
  const paths = ids.map((id) => {
    const p = uploadPath(runDir, id);
    if (!p) throw new Error(`not an upload: ${String(id)}`);
    try {
      Deno.statSync(p);
    } catch {
      throw new Error(
        "a pasted file is gone (the run it was pasted into has ended) — remove its chip and paste it again",
      );
    }
    return p;
  });
  const out = inputOf(
    [{ type: "text", text }, ...paths.map((path) => ({ type: "attachment", path }))],
    { roots: [uploadsDir(runDir)], cap, log, limits },
    "paste",
  );
  for (const p of paths) {
    try {
      Deno.removeSync(p);
    } catch { /* already gone: the block is what matters now */ }
  }
  return out;
}
