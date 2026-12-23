// What each provider accepts in one image block, one document block and one REQUEST — declared by the
// provider (`Provider.attachmentLimits`), enforced per block by `imageBlock` before a block can enter a
// transcript, and per request in the adapter, where the transcript becomes a request
// (see `AttachmentLimits` in `../repl/sendable.ts` for why a per-MESSAGE count cannot bound a transcript).
import type { AttachmentLimits } from "../repl/sendable.ts";

/**
 * Bedrock Converse. The per-block sizes are quoted from the API reference for `Message.content` (fetched
 * 2026-09-25, docs.aws.amazon.com/bedrock/latest/APIReference/API_runtime_Message.html): "You can include
 * up to 20 images. Each image's size, height, and width must be no more than 3.75 MB, 8000 px, and 8000
 * px, respectively. You can include up to five documents. Each document's size must be no more than 4.5
 * MB. If you include a ContentBlock with a document field in the array, you must also include a
 * ContentBlock with a text field." (The last rule is `toConverse`'s to keep.) MB taken as decimal, the
 * smaller reading: being wrong the other way poisons the conversation.
 *
 * **THE COUNTS ARE PER REQUEST, AND THAT IS MEASURED — the documentation's "per message" reading is what
 * killed a conversation.** Measured live 2026-09-25 against `us.anthropic.claude-haiku-4-5-20251001-v1:0`
 * (one `ConverseCommand` per shape, tiny txt documents and a 64x64 PNG). Every refusal was
 * `ValidationException`, HTTP 400. Verbatim, and note the CURLY apostrophe in the document message:
 *
 *     5 documents in 1 message            accepted
 *     5 documents over 5 messages         accepted
 *     6 documents in 1 message            REFUSED  "You can’t include more than 5 documents in a
 *                                                   request. Reduce the number of documents and retry
 *                                                   your request."
 *     6 documents over 6 messages         REFUSED  the same message, word for word
 *     6 documents over 4 messages (3,1,1,1)  REFUSED  the same — this is the shape that killed a real
 *                                                   workspace conversation on 2026-09-25
 *     6 documents + 1 image               REFUSED  the document message; it comes first
 *
 *     20, 21, 30, 105 images in 1 message accepted, accepted, accepted, REFUSED — so the documented
 *                                         20-per-message is NOT enforced at all
 *     100 images over 20 messages         accepted
 *     101 images over 21 messages         REFUSED  "The model returned the following errors: Too much
 *                                                   media: 0 document pages + 101 images > 100"
 *     105 images in 1 message             REFUSED  the same, "0 document pages + 105 images > 100"
 *     5 documents + 100 images            accepted — a txt document is 0 pages, so the two budgets are
 *                                         independent for text documents
 *
 * So: documents are capped at 5 per REQUEST by the service, images at 100 per REQUEST by the model, and
 * the image budget is really a MEDIA budget shared with document PAGES ("0 document pages + N images >
 * 100"). A multi-page PDF therefore spends image budget we cannot count here — no page count is known
 * before the request — which is why the "Too much media" refusal is also mapped for repair
 * (`rejection.ts`, `converseRejection`) rather than only prevented.
 *
 * (A 1x1 PNG is refused with "Could not process image" whatever the count — a trap for a probe, not a
 * limit. The image probes above use a 64x64 PNG.)
 */
export const BEDROCK_LIMITS: AttachmentLimits = {
  provider: "Bedrock",
  image: { bytes: 3_750_000, side: 8000, perRequest: 100 },
  document: { bytes: 4_500_000, perRequest: 5 },
  // Images PLUS document pages, one budget (the table above; confirmed live 2026-09-25 with a 3-page PDF
  // and 99 images: "Too much media: 3 document pages + 99 images > 100").
  mediaPerRequest: 100,
};

/**
 * The Anthropic Messages API direct (`anthropic.ts`). Restored from 844f223 (deleted in 966b0e1 because no
 * provider declared it), with the image size CORRECTED and the counts restated per REQUEST:
 *
 * - **image bytes: 5 MiB of BASE64, which is 3,932,160 raw bytes — not the documented "5 MB" of file.** The
 *   limit is the MODEL's, and it is counted on the base64 string: measured through Bedrock on the same
 *   models, a 4.32 MB PNG was refused with `image exceeds 5 MB maximum: 5763444 bytes > 5242880 bytes`
 *   (`~/.loom/library/bedrock-converse-rejections`). The first version's 5,000,000 raw bytes would have let
 *   a 4.5 MB image into a transcript and poisoned it. 5242880 x 3/4 = 3932160.
 * - **8000 px a side** (Anthropic docs, "Vision"). The same page says a request with MORE THAN 20 images
 *   caps each at 2000 px; `AttachmentLimits` has no shape for a limit that depends on the count, so that
 *   one is NOT prevented — its refusal names the block (`messages.N.content.M...`) and is quarantined.
 * - **100 images per request** (docs), and one MEDIA budget of images plus PDF pages (docs: 100 PDF pages
 *   per request; the shared budget is the model's own `Too much media: N document pages + M images > 100`,
 *   measured through Bedrock). The smaller reading, as for Bedrock.
 * - **documents: no count is documented**, so null. Bytes: the whole REQUEST is capped at 32 MB (docs,
 *   "PDF support") and a document travels as base64, so a document past 24 MB (32 x 3/4) cannot fit
 *   in any request at all.
 *
 * MEASURED live 2026-10-02 (a key was on the machine): these limits are NOT enforced by any of the models
 * tried, so nothing is refused here for a size reason - and the direct API ACCEPTED a 1x1 PNG that Bedrock's
 * Converse refused. Any minimum-size refusal is therefore Bedrock's own, and it belongs in `BEDROCK_LIMITS`
 * rather than as a floor here. The case that measured it was deleted from `tests/live/anthropic.ts`,
 * as its own comment instructed; `tests/anthropic_test.ts` pins the LOCATING half of a rejection (a block
 * index, from a fabricated error) without a live call.
 */
export const ANTHROPIC_LIMITS: AttachmentLimits = {
  provider: "Anthropic",
  image: { bytes: 3_932_160, side: 8000, perRequest: 100 },
  document: { bytes: 24_000_000, perRequest: null },
  mediaPerRequest: 100,
};

/**
 * OpenAI-compatible endpoints: OpenAI's documented "up to 20MB per image" (OpenAI docs, "Images and
 * vision"), and for files "up to 100 pages and 32MB of total content in a single request" (OpenAI docs,
 * "File inputs"). No side limit: OpenAI RESIZES a large image rather than refusing it. A vLLM or other
 * compatible server documents none of its own, so this is the default for all of them.
 *
 * The COUNTS are null — not "no limit", but nothing MEASURED. There is no OpenAI key on this machine
 * (2026-09-25), and a guessed count would either refuse legitimate attachments or leave the real cap
 * unenforced; the documented page/byte budget is not a block count. Measure before filling these in.
 */
export const OPENAI_LIMITS: AttachmentLimits = {
  provider: "OpenAI-compatible endpoint",
  image: { bytes: 20_000_000, side: null, perRequest: null },
  document: { bytes: 32_000_000, perRequest: null },
};

/**
 * THE LIMITS A PROTOCOL'S PROVIDER DECLARES (`Provider.attachmentLimits`), by protocol: ONE map, read by every
 * provider class and by the factory's `KeylessProvider`, which must declare its real provider's limits
 * before that provider exists. `chatgpt` speaks OpenAI's wire; `scripted` stands in for Bedrock.
 */
export function limitsOf(protocol: string): AttachmentLimits {
  return protocol === "anthropic"
    ? ANTHROPIC_LIMITS
    : protocol === "bedrock" || protocol === "scripted"
    ? BEDROCK_LIMITS
    : OPENAI_LIMITS;
}
