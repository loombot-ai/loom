// The `Attachment` VALUE — a file that rides along with whatever message it is part of.
//
// It was `attach.ts` until 2026-10-18, when `attach(path)` was merged into `read`: ONE verb opens a file,
// and the file's own bytes decide whether what comes back is numbered text or an Attachment, so there is
// no longer a name for the caller to choose between.
//
// **WHAT LEFT THIS FILE, and why.** It used to hold the sendable check — a boolean plus the refusal — on
// the ground that it was where a file became an Attachment. It is not the only place a file becomes a
// BLOCK: the harness builds them too (`../../blocks.ts`), and it decided the type again, its own way. Two
// answers to one question is what produced the bug `sendable.ts` exists to prevent (a PDF sent as
// `image/png`), so on 2026-10-18 the question moved to `../sendable.ts` `classify`, and `read` and the
// backstop now get the SAME answer from the SAME call. What is left here is the value and nothing else.
//
// THE AUDIENCE RULE, which is the whole reason the verb was never called `show`: an Attachment reaches
// YOU, or a child. ![alt](path) in your reply reaches the HUMAN — and so does the viewer, which is why
// "put this file on my screen" is not a `read`. (tracking:images-attach-in-markdown-out §1, §6.3.)

const NOT_TEXT =
  'an Attachment is a value, not text — return it in a list: ["chart:", await read(p)]';

/**
 * A file that rides along with whatever message it is part of. NEVER text, on purpose.
 *
 * The previous design returned a marker STRING and the harness regex-parsed it back out, so text ABOUT a
 * marker and a marker were the same bytes: a file the agent merely read could forge one, and a marker
 * nested in JSON silently failed. A value has neither problem — `encode()` (./value.ts) finds it by
 * IDENTITY wherever it sits, and the wire carries it as a part of its own, so there is nothing to forge.
 *
 * So every door to a string THROWS, naming the list form. `Symbol.toPrimitive` covers a template literal
 * and `String(x)` (hint "string") and `x + ""` (hint "default"); `toString` covers a caller that asks
 * for it by name. `console.log` goes through `Deno.inspect`, which the custom inspect below answers, so
 * LOGGING one prints rather than throws.
 *
 * **No `toJSON`.** `JSON.stringify` calls `toJSON` BEFORE the replacer, so defining one would hide the
 * attachment from `encode()`'s replacer. Without it, user code that `JSON.stringify`s one gets
 * `{"path":…}` — text, which is correct: text is text.
 */
export class Attachment {
  /** Resolved and proved readable at construction — the harness re-reads exactly this file. */
  readonly path: string;
  /**
   * ONE line the result has to carry about this file, or absent for every ordinary Attachment.
   *
   * `read` sets it when it was handed `from`/`to`/`numbers` for a file those cannot apply to: the caller
   * asked for something that addresses LINES, a non-text file has none, and the contract is to IGNORE it
   * and SAY SO ONCE rather than refuse the call. Where it is said is the message the value rides with, so
   * `encode()` (./value.ts) puts this line in the text part just before the file. Nothing else reads it —
   * and it is deliberately NOT in `Deno.customInspect`, so `console.log` of one still prints the file and
   * not a sentence about the call that produced it.
   */
  readonly note?: string;
  constructor(path: string, note?: string) {
    this.path = path;
    if (note) this.note = note;
    Object.freeze(this);
  }
  [Symbol.toPrimitive](): never {
    throw new TypeError(NOT_TEXT);
  }
  toString(): never {
    throw new TypeError(NOT_TEXT);
  }
  [Symbol.for("Deno.customInspect")](): string {
    return `Attachment(${JSON.stringify(this.path)})`;
  }
}
