/**
 * THE REQUEST-WIDE ATTACHMENT CAP: no request loom sends may carry more attachments than the provider
 * takes, whatever the transcript has accumulated.
 *
 * **Why this exists, measured.** A provider counts documents PER REQUEST and every request re-sends the
 * whole transcript, so attachments ACCUMULATE: the Nth document poisons the conversation permanently, and
 * the first request after a restart fails exactly like the last one before it. A real workspace
 * conversation died that way on 2026-09-25 — 6 documents across 4 messages, "You can’t include more than
 * 5 documents in a request" on every turn, the agent parking each time. The per-block checks
 * (`imageBlock`, `read()`) cannot prevent it: each block was individually fine.
 *
 * **The shape of the fix is the quarantine path’s** (`../quarantine.ts`): nothing is destroyed and the
 * model is TOLD. The OLDEST attachments over the cap are replaced, in the REQUEST only, by a text note
 * naming the attachment, its size and where its bytes are; the newest survive, because they are the ones
 * being worked on. Unlike quarantine this touches no transcript — the caller gets a copy — so there is
 * nothing to archive: the bytes are still in the transcript (and on disk at `path`, which the note names,
 * so the model can read them back with ordinary file code).
 *
 * The numbers and the verbatim refusals are in `./attachment_limits.ts`. A cap of null is "not measured"
 * and nothing is dropped for it.
 */
import type { AttachmentKind, AttachmentLimits } from "../repl/sendable.ts";
import { DOCUMENTS_AS_TEXT, mb } from "../repl/sendable.ts";
import type { ChatMessage } from "./types.ts";
import { decodeBase64 } from "@std/encoding/base64";
import { pdfPages } from "../estimate.ts";

/** One image or document block in a transcript, and where it sits. */
export interface Attached {
  kind: AttachmentKind;
  /** What to call it in a note or a refusal: a document’s name, an image’s media type. */
  name: string;
  /** The bytes the block carries, decoded — `data` is base64, which is a third larger. */
  bytes: number;
  /** Where those bytes are on disk, when the block came from a file (`imageBlock` records it). */
  path?: string;
  /** Index into the message array it was found in. */
  index: number;
  /** Index into that message’s content array. */
  block: number;
  /** What it spends of the MEDIA budget (`AttachmentLimits.mediaPerRequest`): 1 for an image, a document's
   * PAGES (`mediaPages`). Absent is counted as that default — 1, or 0 for a document. */
  media?: number;
  /** Which limit LEFT IT OUT, when `overCap` chose it: its own kind's count, or the shared media budget.
   * A fact about this attachment and the limits — never about the conversation — so `dropNote` can name
   * the real reason and stay byte-identical on every later request. */
  over?: "count" | "media";
}

/**
 * The pages a document spends of Bedrock's media budget ("N document pages + M images > 100").
 *
 * A PDF: its pages, counted by `estimate.ts`'s `pdfPages`. **A PDF whose pages cannot be counted is charged
 * the WHOLE budget** (`budget`), because that is the only number it cannot exceed and still be sent — a
 * guess below it can under-count, and an under-count is a request the service refuses. The cost is that
 * such a PDF travels with no other media, the rest left out with notes. How often a real PDF is uncounted
 * is NOT measured: a PDF 1.5+ MAY keep its page objects inside compressed object streams, where
 * `pdfPages` does not look — but Ghostscript 10.07 writing object streams still left all 3 page objects of
 * a test PDF outside them (checked 2026-09-25). A PDF that is not even parseable as one counts here too.
 *
 * Anything else: 0. MEASURED for txt ("5 documents + 100 images accepted", `attachment_limits.ts`); NOT
 * measured for doc/docx/xls/xlsx/html/md/csv, which are assumed to spend no pages either.
 */
export function mediaPages(
  format: string | undefined,
  bytes: () => Uint8Array,
  budget: number | null | undefined,
): number {
  if (format !== "pdf") return 0;
  return countPages(bytes) ?? budget ?? 1;
}

function countPages(bytes: () => Uint8Array): number | undefined {
  try {
    return pdfPages(bytes());
  } catch {
    return undefined;
  }
}

/** A document block's counted pages (-1: uncounted), by block, so a request does not decode every PDF in
 * the transcript again — a block is immutable once it is in one. */
const pagesOf = new WeakMap<object, number>();

// deno-lint-ignore no-explicit-any
function blockMedia(b: any, budget: number | null | undefined): number {
  if (b.type === "image") return 1;
  if (b.format !== "pdf") return 0;
  let p = pagesOf.get(b);
  if (p === undefined) {
    p = countPages(() => decodeBase64(String(b.data ?? ""))) ?? -1;
    pagesOf.set(b, p);
  }
  return p >= 0 ? p : mediaPages("pdf", () => new Uint8Array(), budget);
}

/** The decoded size of a base64 payload, without decoding it. */
function b64Bytes(data: unknown): number {
  const s = typeof data === "string" ? data : "";
  const pad = s.endsWith("==") ? 2 : s.endsWith("=") ? 1 : 0;
  return Math.max(0, Math.floor(s.length / 4) * 3 - pad);
}

/**
 * Every image and document block in `messages`, OLDEST FIRST — the order a cap drops them in.
 *
 * Any message with array content is scanned, because attachments arrive in three shapes: a human’s
 * message, an exec’s `output` message, and a tool RESULT (a repl return carrying a `read()` Attachment).
 */
export function attachmentsInTranscript(
  messages: ChatMessage[],
  /** When given, each entry carries its MEDIA cost against these limits' budget (`Attached.media`). */
  limits?: AttachmentLimits,
): Attached[] {
  const out: Attached[] = [];
  for (let i = 0; i < messages.length; i++) {
    const content = messages[i]?.content;
    if (!Array.isArray(content)) continue;
    for (let j = 0; j < content.length; j++) {
      const b = content[j];
      if (b?.type !== "image" && b?.type !== "document") continue;
      out.push({
        kind: b.type,
        name: b.type === "document"
          ? String(b.name ?? b.format ?? "document")
          : String(b.media_type ?? "image"),
        bytes: b64Bytes(b.data),
        ...(typeof b.path === "string" ? { path: b.path } : {}),
        index: i,
        block: j,
        ...(limits?.mediaPerRequest != null
          ? { media: blockMedia(b, limits.mediaPerRequest) }
          : {}),
      });
    }
  }
  return out;
}

/** How many of each kind a request may carry, or null for "not measured, so not capped". */
function capOf(limits: AttachmentLimits, kind: AttachmentKind): number | null {
  return limits[kind].perRequest;
}

/**
 * The text that stands in for a dropped attachment. Names it, its size, and where its bytes are — the
 * same three things `placeholder()` names for a quarantined block, and for the same reason: a model that
 * is told what went missing can ask for it back or read it, while a silent drop makes it answer about a
 * document it cannot see.
 *
 * **A FUNCTION OF THE ATTACHMENT AND THE LIMITS, AND OF NOTHING ELSE.** It used to say how many
 * attachments the conversation HELD, which made every note change the moment another attachment arrived:
 * the prompt prefix then moved from the first dropped attachment onward on EVERY turn, and a prompt cache —
 * a byte prefix — could never reuse anything after it. Measured on Bedrock with six PDFs (issue #1): a
 * cache-read share of 0.17 where a stable prefix reads 0.87. A count of the conversation is a fact about
 * the request, so it has no business in text that is written once and re-sent for ever.
 *
 * **And it does not invite the loop it measures** (issue #2): re-attaching the file pushes another, older
 * attachment out, so the way back to the content is ordinary file code — not another attachment.
 */
export function dropNote(a: Attached, limits: AttachmentLimits): string {
  const max = capOf(limits, a.kind);
  // BYTES under a tenth of a megabyte: `mb()` is the unit provider LIMITS are stated in, and it renders a
  // 45-byte note-worthy document as "0 MB" — measured live against Bedrock on 2026-09-25, where the model
  // quoted "(paper-0-txt, 0 MB)" back. A size the model reads has to be a size.
  const size = a.bytes < 100_000 ? `${a.bytes} bytes` : mb(a.bytes);
  const where = a.path
    ? `Nothing was destroyed: its bytes are unchanged in ${a.path}, and still in this conversation’s own history.`
    : "Nothing was destroyed: its bytes are still in this conversation’s own history, though not on disk anywhere else.";
  // WHICH LIMIT LEFT IT OUT, as `overCap` recorded it — a fact about this attachment, so the note is the
  // same on every request. A kind with no count of its own (images) can only be over the shared budget.
  const why = a.over === "count" && max !== null
    ? `takes at most ${max} ${a.kind}s per request`
    : `takes at most ${limits.mediaPerRequest} images plus document pages per request`;
  return `[loom] a ${a.kind} (${a.name}, ${size}) was left out of THIS request: ${limits.provider} ` +
    `${why}, so the oldest are ` +
    `replaced by a note like this one and the newest kept. ${where} Attaching it again pushes another, ` +
    `older attachment out. ${asText(a)}`;
}

/**
 * HOW TO GET THIS ATTACHMENT'S CONTENT WITHOUT ATTACHING IT — the sentence both notices end with.
 *
 * **IT NAMES AN ENTRY, NOT A TOOL THE CONTAINER MAY NOT HAVE** (issue #6, follow-up to #2). These notices
 * used to say `pdftotext <file> -`, and a container has no `pdftotext`: in the run that filed the issue the
 * model's first call was `which tesseract pdftotext python3` and it found none of them, so the sentence
 * named a way out that did not exist and the model went on cycling through the attachments. The system
 * library ships `reading-a-pdf`, whose module is pure Deno, so it works wherever loom does — that is the
 * instruction, and `pdftotext` is mentioned only as the thing to use IF it happens to be installed.
 */
function asText(a: Attached): string {
  // A DOCUMENT'S way out is the system library's entry, spelled ONCE (`sendable.ts`), so the notice, the
  // refusal and the drop note cannot teach a model three different things.
  if (a.kind === "document") return DOCUMENTS_AS_TEXT;
  return "ordinary file code (`read()`, or a script)";
}

/**
 * Which of `all` (oldest first) a request leaves out: the OLDEST past the caps — the per-kind counts AND the
 * shared media budget (images plus document PAGES, `mediaPerRequest`), counted the way Bedrock counts
 * them — so the newest survive; they are the ones being worked on. Oldest first, like its input. The ONE rule, shared by
 * `capAttachments` (what a request drops) and `leftOutBy` (what a new payload will make it drop), so the
 * door can never announce a different set from the one the request then leaves out.
 */
export function overCap(all: Attached[], limits: AttachmentLimits): Attached[] {
  const max = { image: capOf(limits, "image"), document: capOf(limits, "document") };
  const budget = limits.mediaPerRequest ?? null;
  const kept = { image: 0, document: 0 };
  let media = 0;
  const out: Attached[] = [];
  // NEWEST first, each kept while every budget still holds it; what does not fit is left out and the walk
  // goes on, so an older, smaller one can still travel. The newest always fits when it fits alone, which
  // is what the door (`tooMuchMedia`, `tooMany`) guarantees for anything attached through it.
  for (let k = all.length - 1; k >= 0; k--) {
    const a = all[k];
    const cost = a.media ?? (a.kind === "image" ? 1 : 0);
    const cap = max[a.kind];
    const fits = (cap === null || kept[a.kind] + 1 <= cap) &&
      (budget === null || media + cost <= budget);
    if (fits) {
      kept[a.kind]++;
      media += cost;
    } else {
      // WHICH limit said no, recorded on the attachment so its note can name it (`dropNote`) without
      // knowing anything about the conversation.
      out.push({ ...a, over: cap !== null && kept[a.kind] + 1 > cap ? "count" : "media" });
    }
  }
  return out.reverse();
}

/** Images plus document pages in `items` — the media budget they would spend. */
function mediaOf(items: Attached[]): number {
  return items.reduce((n, a) => n + (a.media ?? (a.kind === "image" ? 1 : 0)), 0);
}

/** Why ONE payload can never be sent under the media budget, or null. `tooMany` (`sendable.ts`) is the
 * same question asked of the counts. */
export function tooMuchMedia(items: Attached[], limits: AttachmentLimits): string | null {
  const budget = limits.mediaPerRequest ?? null;
  const n = mediaOf(items);
  if (budget === null || n <= budget) return null;
  return `it spends ${n} of the media budget (images plus document pages), and ${limits.provider} takes ` +
    `at most ${budget} per request`;
}

/**
 * `messages` with the OLDEST over-cap attachments replaced by `dropNote` text — a COPY, sharing every
 * message and block that did not change, and the input array ITSELF when nothing was over the cap (so the
 * common case costs one scan and the request is byte-identical to what it was).
 *
 * **Message and block INDICES are preserved**, which is what lets an adapter keep mapping a refusal back
 * to a transcript block (`origins` in `toConverse`): a dropped attachment becomes a text block in the same
 * slot, so `messages.4.content.1` still names transcript block 1 of message 4.
 */
export function capAttachments(
  messages: ChatMessage[],
  limits: AttachmentLimits,
): { messages: ChatMessage[]; dropped: Attached[] } {
  const all = attachmentsInTranscript(messages, limits);
  const dropped = overCap(all, limits);
  if (!dropped.length) return { messages, dropped };
  const out = messages.slice();
  for (const a of dropped) {
    const m = { ...out[a.index] };
    const content = (m.content as unknown[]).slice();
    content[a.block] = { type: "text", text: dropNote(a, limits) };
    m.content = content;
    out[a.index] = m;
  }
  return { messages: out, dropped };
}

/**
 * Which assistant turns' SIGNED REASONING may no longer be sent, because the prefix it was signed against
 * has moved (issue #1, part (b)).
 *
 * A thinking signature is bound to the content BEFORE it, so when the cap replaces an attachment with a
 * note, every assistant turn generated while that attachment was still sent now sits after a prefix that
 * does not exist any more — and Bedrock refuses the whole request ("Invalid `signature` in `thinking`
 * block. The block is bound to a different conversation ... first at `messages.6.content.1`"). Measured in
 * the issue's runs: 36-37 of 42 model calls were that error.
 *
 * The set the cap left out when a turn was generated is `overCap` over the attachments BEFORE it — the
 * cap drops the oldest, so that is exactly what was dropped then. A turn whose set is the set dropped NOW
 * has an unchanged prefix and keeps its reasoning (dropping it would throw away the cache and the model's
 * own thinking for nothing). Any other turn is stale — including one whose prefix is unchanged but whose
 * OWN reply was generated against a set that has moved: Bedrock binds a signature to the content before
 * the block AND to the turn it sits in, so a turn is only safe when both are what they were.
 *
 * The answer is a set of TRANSCRIPT indices, and the caller leaves those turns' reasoning out of the
 * REQUEST only: the transcript keeps it, so a later turn — or a compaction — can still see what was thought.
 */
export function staleReasoning(messages: ChatMessage[], limits: AttachmentLimits): Set<number> {
  const all = attachmentsInTranscript(messages, limits);
  const now = new Set(overCap(all, limits));
  const stale = new Set<number>();
  for (let i = 0; i < messages.length; i++) {
    if (messages[i]?.role !== "assistant" || !messages[i].reasoning) continue;
    const then = new Set(overCap(all.filter((a) => a.index < i), limits));
    if (then.size !== now.size || [...then].some((a) => !now.has(a))) stale.add(i);
  }
  return stale;
}

/**
 * The attachments already in the conversation (`have`) that adding `add` will push OUT of every later
 * request — what the door (`../repl/repl.ts` `#overLimit`) TELLS the model, rather than refusing. Refusing
 * was a wall: once a conversation held five documents no sixth could ever be attached, although the cap
 * already sends the newest five and leaves a note for the rest. `add` is newest, so it is never what drops.
 */
export function leftOutBy(
  have: Attached[],
  add: Attached[],
  limits: AttachmentLimits,
): Attached[] {
  // BY POSITION, not by identity: `overCap` returns each left-out attachment with the limit that dropped
  // it recorded on it (`Attached.over`), so the ones already in the conversation come back as copies.
  const at = (a: Attached) => a.index + ":" + a.block;
  const before = new Set(overCap(have, limits).map(at));
  const mine = new Set(have.map(at));
  return overCap([...have, ...add], limits).filter((a) => mine.has(at(a)) && !before.has(at(a)));
}

/**
 * The door's line for `leftOutBy`'s answer, or null when nothing drops out.
 *
 * **IT SAYS WHAT TO DO INSTEAD, because the loop it is part of is otherwise endless** (issue #2): a task
 * that needs more documents than the limit has the model read them one per turn, each read pushing out the
 * one it needs next, so it never holds all of them and re-reads the same set in a fixed cycle — 148 turns
 * ran into the timeout. A generic repeated-call notice was tried and in 5 guarded loops the model never
 * acted on it, so the sentence is in THIS call's result and names the way out: the content as text, or in
 * code. Re-attaching is the one thing that cannot help, and it is what the old wording invited.
 */
export function leftOutNote(dropping: Attached[], limits: AttachmentLimits): string | null {
  if (!dropping.length) return null;
  const names = dropping.map((a) => a.name).join(", ");
  return `[loom] attached — and past ${limits.provider}’s per-request limit (${
    limitText(limits)
  }), so ` +
    `from the next request on ${
      dropping.length === 1 ? "this older attachment is" : "these older attachments are"
    } ` +
    `left out, a note standing in for each: ${names}. Nothing is destroyed — the bytes stay in this ` +
    `conversation’s history. **Attaching it again will not help**: it pushes another, older attachment ` +
    `out, so the conversation can never hold more than the limit at once. ${DOCUMENTS_AS_TEXT} ` +
    `Working on the files in code is the other way, and has no per-request limit either.`;
}

function limitText(limits: AttachmentLimits): string {
  const parts: string[] = [];
  if (limits.document.perRequest !== null) parts.push(`${limits.document.perRequest} documents`);
  if (limits.image.perRequest !== null) parts.push(`${limits.image.perRequest} images`);
  if (limits.mediaPerRequest) parts.push(`${limits.mediaPerRequest} images plus document pages`);
  return parts.join(", ");
}
