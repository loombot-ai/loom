// `imageBlock` — the ONE place a file becomes a content block a model will read.
//
// Every model-bound attachment passes through here, at the moment it enters a model's context: a repl's
// returned value, a parent's send to a child, a task (tracking:images-attach-in-markdown-out
// §3). One function, so the scope rule, the byte sniff and the refusal cannot drift between the hops.
//
// It runs in the HARNESS, which has no `--allow-read` of its own — so the scope check here is a BACKSTOP,
// re-derived from the read roots the sender was granted. The MECHANISM is the check in the sender's own
// process (the repl's `read()`), where the sandbox actually applies and the OS answers "may I read
// this?" without drifting. The backstop exists because what reaches the harness does not have to have
// come from that mechanism: code in the repl can reach its own protocol channel (`repl/js/wire.ts`)
// and send any event it likes. Without this, writing one by hand would reopen the read-scope escape the sandbox closes.
import { resolve, SEPARATOR } from "@std/path";
import { encodeBase64 } from "@std/encoding/base64";
import type { ContentBlock } from "./worker/types.ts";

/**
 * What `imageBlock` builds: the block a model reads a FILE as — `text` (a file whose bytes are text,
 * sent whole; the formats that MUST go this way are `PLAIN_TEXT_FORMATS`), `image`, or `document` (a
 * format that needs parsing). "Everything but a text block" is exactly the shape an OpenAI-compatible
 * endpoint refuses for the whole conversation. A REFUSAL is still `null`, never a block.
 */
export type FileBlock = ContentBlock;
import {
  type AttachmentKind,
  type AttachmentLimits,
  classify,
  describeUnsendable,
  isMpo,
  pastLimits,
  singleFrameJpeg,
  tooMany,
} from "./repl/sendable.ts";
import type { Part } from "./repl/js/value.ts";

/** Where a refusal's reason goes: an operator's log, never the model. */
interface BlockLog {
  writeLine(line: string): void;
}

/** True when `abs` is one of `roots` or inside one. Both sides already `resolve`d. */
function inRoots(abs: string, roots: string[]): boolean {
  return roots.some((r) => abs === r || abs.startsWith(r + SEPARATOR));
}

/**
 * `abs`'s REAL path when that is inside a real-pathed root; `"outside"` when it is not; `"missing"` when
 * it does not resolve and its text is inside (a missing file outside is still "outside"). A scope check on the TEXT let a symlink already in the workdir name a file
 * outside it (2026-09-25); the target is what gets read, so the target is what is checked. Roots are
 * compared both as given and real-pathed, since a root may itself be spelled through a link (`/var`).
 */
export function realInRoots(abs: string, roots: string[]): string | "outside" | "missing" {
  const all = roots.flatMap((r) => {
    const a = resolve(r);
    try {
      return [a, Deno.realPathSync(a)];
    } catch {
      return [a];
    }
  });
  let real: string;
  try {
    real = Deno.realPathSync(abs);
  } catch {
    // Nothing to resolve, so nothing to follow: the text is all there is, and outside is still outside.
    return inRoots(abs, all) ? "missing" : "outside";
  }
  return inRoots(real, all) ? real : "outside";
}

/**
 * A file as an image or document block — or `null`, having logged why not.
 *
 * resolve, scope-check against `roots`, read, sniff the BYTES, base64. `path` should be absolute; a
 * relative one resolves against the harness's cwd, which is almost never what a caller means.
 *
 * **A refusal is `null` and SILENT toward the model; the reason goes to `log`.** The sender's own
 * mechanism has already given the good error at the call site (a missing file, a wrong type, a path
 * outside its sandbox), so reaching a refusal here means the request did NOT come through it — and
 * answering such a request in the model's context would make it a channel for text nobody wrote. The
 * caller decides what a `null` means for its hop; none of them turns it into a chatty message.
 *
 * Checked on the REAL path (`realInRoots`), not on the text: a symlink in the workdir pointing out of it
 * is refused, and a link that stays inside is followed. Checking the text would inherit the same hole
 * `--allow-read` itself has (loom-hq/docs/loom-design.md §8), and a backstop that inherits its sandbox's
 * hole backstops nothing.
 */
export function imageBlock(
  path: string,
  roots: string[],
  log: BlockLog,
  limits: AttachmentLimits,
): FileBlock | null {
  const scoped = realInRoots(resolve(path), roots);
  if (scoped === "missing") {
    log.writeLine(`[loom] could not read ${path}: no such file`);
    return null;
  }
  if (scoped === "outside") {
    log.writeLine(`[loom] refused to inline ${path}: outside the sender's read scope`);
    return null;
  }
  const abs = scoped;
  let bytes: Uint8Array;
  try {
    bytes = Deno.readFileSync(abs);
  } catch (e) {
    log.writeLine(`[loom] could not read ${path}: ${e instanceof Error ? e.message : e}`);
    return null;
  }
  // **The BYTES decide, not the extension**, and a file that is not an image at all is refused here
  // rather than sent. Reported 2026-09-18: a .pdf produced `media_type: "image/png"` — the old code was
  // `MEDIA[ext] ?? "png"`, which CLAIMS every unknown extension is a PNG. Bedrock replied `The model
  // returned the following errors: Could not process image`, which names neither the file nor the
  // reason, and the turn was lost with no way to tell what had gone wrong.
  //
  // **AND IT IS THE SAME DECISION `read()` MADE** (2026-10-18). One `classify` call — the same function
  // the verb ran in the sender's own process — so the mechanism and this backstop cannot disagree about
  // what a file is. Before that this function sniffed for itself, and a second answer to one question is
  // how the bug above came about the first time.
  const kind = classify(bytes, abs);
  // **PAST THE PROVIDER'S LIMIT, refused HERE — before any block exists** (2026-09-25). A block the provider
  // rejects would already be in the transcript, and every later request re-sends it and fails the same way:
  // a poisoned conversation no message can rescue. Every entry point comes through this function, so a
  // repl return, a stdin or task attachment and a paste all inherit it; each caller says the reason aloud.
  const past = pastLimits(bytes, limits, abs);
  if (past) {
    log.writeLine(`[loom] refused to inline ${path}: ${past}`);
    return null;
  }
  // `typeof kind === "string"` is `classify`'s TWO SPELLINGS of TEXT, folded in one place: `"text"` is a
  // file whose reader may act on lines, `{ block: "text" }` one whose bytes are not text but that still
  // travels as a text block. Both go through `fileAsText` below.
  //
  // A file of the wrong type is refused the same way, and it is the sender's own check that would have
  // thrown on it — so reaching here means the request did not come through that check. Logged, and
  // silent, exactly like an out-of-scope path.
  if (kind === "unsendable") {
    log.writeLine(`[loom] refused to inline ${path}: ${describeUnsendable(bytes)}`);
    return null;
  }
  if (typeof kind === "string") return fileAsText(abs, extensionOf(abs), bytes);
  if (kind.block === "text") return fileAsText(abs, kind.format, bytes);
  if (kind.block === "image") {
    // **A MULTI-PICTURE JPEG IS SENT AS ITS FIRST FRAME** (2026-11-28, from a real 400: "The declared image MIME
    // type (image/jpeg) does not match the actual image format (mpo)"). A phone camera writes the main picture and
    // its depth/HDR partners into one file; the bytes ARE a JPEG, and most endpoints take them - but one that reads
    // the MPF marker refuses the whole turn, and a refused turn is a conversation no later message can rescue. The
    // first frame is the picture a person means, so it is what travels: `singleFrameJpeg` cuts the file at the end
    // of frame 1 and the MPF segment goes with the rest.
    const single = isMpo(bytes) ? singleFrameJpeg(bytes) : bytes;
    return { type: "image", media_type: kind.media_type, data: encodeBase64(single), path: abs };
  }
  // **A DOCUMENT the model reads natively.** A PDF is the case that matters: Bedrock's Converse API takes
  // pdf/csv/doc/docx/xls/xlsx/html as a `document` block, and Anthropic and OpenAI both accept a PDF too.
  // Sending one as `image/png` is what produced `Could not process image` in a real session (2026-09-18)
  // — the bug was the LABEL, not the file.
  return {
    type: "document",
    media_type: kind.media_type,
    format: kind.format,
    // Bedrock requires a non-empty name and rejects most punctuation. Never the full path, which would
    // also leak the directory layout. See `documentName` for what Bedrock actually allows.
    name: documentName(abs.split(SEPARATOR).pop() ?? "document"),
    data: encodeBase64(bytes),
    path: abs,
  };
}

/** The name a TEXT file is captioned with in `fileAsText`'s header. `classify` knows the format when the
 * name was all it had to go on (`{ block: "text" }`); a file whose bytes ARE text is named by its
 * extension, which here is a caption and not a decision. */
function extensionOf(abs: string): string {
  const base = abs.split(SEPARATOR).pop() ?? "";
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : "text";
}

/**
 * A plain-text file as the TEXT the model reads: a header saying which file it is, then the whole of it.
 *
 * The header is not decoration. An image block arrives with no words at all, and a page of markdown
 * spliced into a transcript with nothing naming it reads as the agent's own prose. The BASENAME only,
 * the rule `documentName` follows for the same reason: a block never leaks the directory layout.
 *
 * It also keeps the block non-EMPTY — an empty file's block is the header alone — because a blank text
 * block is refused wherever it sits (measured: `bedrock.ts` `nonBlank`, `anthropic.ts`).
 */
function fileAsText(abs: string, format: string, bytes: Uint8Array): ContentBlock {
  const base = abs.split(SEPARATOR).pop() ?? "file";
  return {
    type: "text",
    text: `[loom] ${base} (a ${format === "md" ? "markdown" : format} file, sent as text):\n` +
      new TextDecoder().decode(bytes),
  };
}

/** What a sender's grants are, for a send that carries attachments: its read roots, and the cap. */
export interface SendScope {
  roots: string[];
  /** `--max-inline-imgs`: one budget for every model-bound payload. */
  cap: number;
  /** The RECEIVING model's provider limits (`Provider.attachmentLimits`) — what a block may be at all. */
  limits: AttachmentLimits;
  log: BlockLog;
}

/**
 * A SEND's parts — a `stdin` message, a task — as the text and blocks of one `input` message.
 *
 * **Every refusal THROWS, naming why, and the sender's call is what fails.** That is the opposite of a
 * repl's return, and deliberately: there, a part `read()` would not have made can only have been
 * written onto the wire by hand, and answering it would make it a channel into the SAME model. Here the
 * error goes back to the caller that asked, and the receiver's context never hears about it — a
 * message about a file it never asked for is exactly the failure "fail at the sender" exists to stop
 * (the design doc's §4). Checked against the SENDER's roots, because the sender is who proved the file:
 * the child's own sandbox never reads it, only its model sees the bytes.
 */
export function inputOf(
  parts: unknown,
  scope: SendScope,
  what: string,
): { text: string; blocks: FileBlock[] } {
  if (!Array.isArray(parts) || !parts.every(isPart)) {
    throw new Error(
      `${what}: expected parts — a string, or a list of strings and Attachments, as encoded`,
    );
  }
  const files = parts.filter((p) => p.type === "attachment");
  if (files.length > scope.cap) {
    throw new Error(
      `${what}: ${files.length} attachments, and one payload takes at most ${scope.cap} ` +
        `(--max-inline-imgs ${scope.cap}) — send at most ${scope.cap} at a time`,
    );
  }
  const blocks: FileBlock[] = [];
  for (const f of files) {
    let why = "";
    const b = imageBlock(f.path, scope.roots, {
      writeLine: (l) => {
        why = l;
        scope.log.writeLine(l);
      },
    }, scope.limits);
    if (!b) throw new Error(`${what}: ${why.replace(/^\[loom\] /, "")}`);
    blocks.push(b);
  }
  // The PROVIDER's per-message counts (Bedrock: 20 images, 5 documents) — past them the message is rejected
  // and, once in the transcript, rejected again on every request. A plain-text file is neither kind: it
  // is sent as a text block, so it is not counted here (nor by `classify`, which is where the door
  // gets the same answer — the SAME call `read()` and `imageBlock` make).
  const many = tooMany(
    blocks.map((b) => b.type).filter((t) => t !== "text") as AttachmentKind[],
    scope.limits,
  );
  if (many) throw new Error(`${what}: ${many}`);
  return { text: parts.map((p) => p.type === "text" ? p.text : "").join(""), blocks };
}

function isPart(p: unknown): p is Part {
  const o = p as Record<string, unknown> | null;
  return !!o && ((o.type === "text" && typeof o.text === "string") ||
    (o.type === "attachment" && typeof o.path === "string"));
}

/**
 * A basename Bedrock will accept as a `document` block name.
 *
 * **The rule, quoted from the error the old version produced:** *"The document file name can only contain
 * alphanumeric characters, whitespace characters, hyphens, parentheses, and square brackets. The name can't
 * contain more than one consecutive whitespace character."*
 *
 * So **no periods and no underscores** — and the expression this replaces was
 * `.replace(/[^\w.-]/g, "_")`, which KEPT both (`\w` is `[A-Za-z0-9_]`) and substituted an underscore for
 * anything else. It preserved precisely the two characters Bedrock rejects and introduced more of one.
 *
 * **Every document has an extension, so this broke every document block on Bedrock, not an unlucky
 * few.** Measured 2026-09-21: a sub-agent told to read a tracking entry called
 * `compaction-by-subagent.md` lost its turn to `ValidationException` on the period, three turns in, with
 * the whole task still ahead of it. Nothing is lost by dropping the extension here — the block carries
 * `format` separately, which is what the model actually reads the type from.
 */
export function documentName(base: string): string {
  const cleaned = base
    // Everything outside Bedrock's set becomes a hyphen. Hyphens have no consecutive-run limit; only
    // whitespace does, which is why this cannot substitute a space.
    .replace(/[^A-Za-z0-9\s()\[\]-]/g, "-")
    // The one length rule in the message: runs of whitespace collapse to a single space.
    .replace(/\s+/g, " ")
    .trim();
  // Non-empty is REQUIRED. A name made entirely of rejected characters would otherwise arrive empty and
  // fail the same call for a different reason.
  return cleaned || "document";
}
