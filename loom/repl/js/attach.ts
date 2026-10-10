// `attach()` — the repl half of putting a file in front of a model, and the scope check that authorises it.
//
// Its own module because what follows is security reasoning, and it has to stay next to the code that
// enforces it: the path is proved readable HERE, in the process the sandbox applies to. The harness half
// is `imageBlock` in `../../blocks.ts`, which re-checks scope as a backstop and refuses silently —
// deliberately, and that comment lives there for the same reason this one lives here.
//
// THE AUDIENCE RULE, which is the whole reason the verb is not called `show`: attach(path) puts a file in
// front of YOU, or of a child. ![alt](path) in your reply puts it in front of the HUMAN.
// (tracking:images-attach-in-markdown-out §1, §6.3.)

import { childLimits, describeUnsendable, pastLimits, sendableType } from "../sendable.ts";

const NOT_TEXT = 'attach() is a value, not text — return a list: ["chart:", attach(p)]';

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
  constructor(path: string) {
    this.path = path;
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

/**
 * `attach(path)` → one `Attachment`. Anything but ONE string throws, naming the fix.
 *
 * One path per call (Xiaohu, 2026-09-25): variadic would split the return type, and `files.map(attach)`
 * would pass the index and the array as paths. So `attach(a, b)`, `attach([a, b])` and a bare
 * `files.map(attach)` all meet the same message.
 *
 * **It resolves and READS the file here, and throws if it cannot.** That is the scope check, and it is
 * here rather than in the harness because THIS is the process the sandbox applies to: the harness runs
 * unrestricted, so a check there has to re-derive the `--allow-read` roots by hand and can drift from
 * them. Letting the OS answer "may I read this?" cannot drift. Measured before this existed: returning
 * a marker for '/etc/passwd' from a repl granted only its workdir produced a real image block. And:
 *
 *  - **The error arrives at the call site**, naming the path, instead of a refusal three layers later.
 *  - **The attachment carries the RESOLVED absolute path**, so the harness re-reads exactly the file
 *    that was authorised rather than re-resolving a relative path against its own idea of the cwd.
 *  - **A file of the wrong TYPE throws here too** — the bytes are already in hand, so the check costs
 *    nothing, and the MECHANISM gives the good error while the harness backstop stays silent.
 *
 * ponytail: the file is read twice, once here to prove it and once in the harness for the bytes. At
 * `--max-inline-imgs` (4) that is negligible; if counts ever grow, send the length and verify it there.
 */
// `arguments` rather than a rest parameter so the signature `help(attach)` documents IS the declared one.
export function attach(path: unknown): Attachment {
  if (arguments.length !== 1 || typeof path !== "string") {
    throw new TypeError(
      `attach() takes one path — for several: files.map(p => attach(p)). It got ${
        describeArgs([...arguments])
      }.`,
    );
  }
  let abs: string;
  let bytes: Uint8Array;
  try {
    abs = Deno.realPathSync(path);
    bytes = Deno.readFileSync(abs);
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    throw new Error(
      `attach(${JSON.stringify(path)}): cannot read that file — ${why}. Files are read with YOUR ` +
        `permissions, so the path has to be inside your workdir or TMPDIR; write it there first ` +
        `if it is not.`,
    );
  }
  if (!sendableType(bytes, abs)) {
    throw new Error(
      `attach(${JSON.stringify(path)}): ${describeUnsendable(bytes)}. A model can read images ` +
        `(PNG, JPEG, GIF, WEBP) and documents (PDF, CSV, DOC/DOCX, XLS/XLSX, HTML, TXT, MD). ` +
        `Convert it first — a plot as PostScript or SVG needs rendering to PNG or PDF.`,
    );
  }
  // PAST THE PROVIDER'S LIMITS: refused HERE, where the agent can act on it. Sent, it would be rejected by
  // the provider after entering the transcript, and every later request would fail the same way.
  const past = pastLimits(bytes, childLimits(), abs);
  if (past) throw new Error(`attach(${JSON.stringify(path)}): ${past}.`);
  return new Attachment(abs);
}

function describeArgs(args: unknown[]): string {
  if (args.length !== 1) return `${args.length} arguments`;
  const a = args[0];
  return Array.isArray(a) ? `an array of ${a.length}` : a === null ? "null" : `a ${typeof a}`;
}
