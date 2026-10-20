// The value contract an exec answers with: text and attachments as parts, or a refusal that says why.
//
// A module of its own because it is a PURE function of the returned value — no bridge, no globals, no
// filesystem — and it is the one part of this program with a written spec outside the code
// (`loom-hq/docs/repl-value.md`). `exec` in `../js_repl.ts` is its only caller.

import { Attachment } from "./attachment.ts";

// ── the value an exec returns ─────────────────────────────────────────────────
/**
 * What crosses the wire from this process to the harness: text, and the files that ride with it.
 *
 * PARTS, not one string, because an attachment is not text — see `Attachment` in ./attachment.ts. The harness
 * builds content blocks from these through `imageBlock` (loom/blocks.ts); nothing on either side parses
 * text looking for an image, so a string that merely LOOKS like one stays text on every hop.
 */
export type Part = { type: "text"; text: string } | { type: "attachment"; path: string };

/**
 * Stage 1 of the value contract: an element, or a list of elements, becomes `Part[]`.
 *
 *   string                                     → itself
 *   number (incl. NaN/±Infinity), boolean, null → String(x)
 *   plain object / array                       → JSON.stringify
 *   Attachment                                 → `[attachment N]` where it sits, the file as a part
 *   anything else                              → throws
 *
 * A top-level array is a LIST OF ELEMENTS joined with "\n"; an array nested inside one is data and
 * becomes JSON. That is the one place the contract needs reading twice, and it is Xiaohu's spec.
 *
 * **AN ARRAY CARRIES NO METADATA.** The top-level branch walks the INDICES, and `JSON.stringify` itself
 * drops non-index properties of an array, so `rows.truncated = true` on a returned array reaches nobody
 * and says nothing — a silent loss in the one place this module exists to refuse them. A verb whose result
 * is an array AND has a flag to report puts the array in a field and the flag beside it (the shape `search`
 * arrived at on 2026-10-20, card t20261020-041001-f536).
 *
 * **An Attachment ANYWHERE gets a meaning.** At the top level (alone, or an element of the list) its
 * `[attachment N]` label is followed directly by the file, so the file sits where the agent put it. Nested
 * in data (`{chart: await read(p)}`, `await Promise.all(...)` at any depth) the label is a string in the
 * JSON and the files follow that element, in order. N counts across the whole value.
 *
 * With no attachment the text is today's contract byte for byte, as one text part — or none at all
 * when that text is empty, which is what "returned nothing" has always meant.
 *
 * Rejecting rather than coercing, because JSON is SILENTLY lossy for the cases that matter: `Map`,
 * `Set`, `Error` and an object holding a function all become `{}` with no error at all.
 */
export function encode(v: unknown): Part[] {
  if (v === undefined) return [];
  const parts: Part[] = [];
  let n = 0;
  const text = (t: string) => {
    if (!t) return;
    const last = parts[parts.length - 1];
    if (last?.type === "text") last.text += t;
    else parts.push({ type: "text", text: t });
  };
  const one = (x: unknown): void => {
    if (typeof x === "string") return text(x);
    if (x === null || typeof x === "boolean" || typeof x === "number") return text(String(x));
    if (x instanceof Attachment) {
      // The NOTE first, so a sentence the verb had to say about the call reaches the model in the same
      // result as the file. `read` sets one when it was handed from/to/numbers for a file those cannot
      // apply to (`./attachment.ts`), and it is the only source of one today.
      if (x.note) text(x.note + "\n");
      text(`[attachment ${++n}]`);
      parts.push({ type: "attachment", path: x.path });
      return;
    }
    check(x, "value", new Set());
    const found: string[] = [];
    text(JSON.stringify(x, (_k, y) => {
      // Found by IDENTITY, in the replacer — which sees an Attachment only because it has no `toJSON`
      // (JSON.stringify calls that first). The label is what the JSON says; the file follows it.
      if (y instanceof Attachment) {
        found.push(y.path);
        // A nested one keeps its note too, inside the label, so this path does not silently drop the
        // one sentence `read` was asked to say (see the top-level branch above).
        return y.note ? `[attachment ${++n}] ${y.note}` : `[attachment ${++n}]`;
      }
      // Non-finite numbers nested in JSON become `null`, indistinguishable from a real null. As a
      // quoted string they stay legible — the only thing bare JSON actually breaks here.
      return typeof y === "number" && !Number.isFinite(y) ? String(y) : y;
    }));
    for (const path of found) parts.push({ type: "attachment", path });
  };
  if (Array.isArray(v)) {
    v.forEach((x, i) => {
      if (i > 0) text("\n");
      one(x);
    });
  } else one(v);
  return parts;
}

/** What kind of thing this is, for an error that names the offender rather than the symptom. */
function kindOf(x: unknown): string {
  if (typeof x === "function") return "a function";
  if (typeof x === "bigint") return "a BigInt";
  if (typeof x === "symbol") return "a Symbol";
  const name = (x as { constructor?: { name?: string } })?.constructor?.name;
  return name ? `a ${name}` : typeof x;
}

/** Walk a value and throw on the first thing JSON would quietly ruin, naming WHERE it is. */
function check(x: unknown, path: string, seen: Set<unknown>): void {
  if (x === null || typeof x === "string" || typeof x === "boolean" || typeof x === "number") {
    return;
  }
  if (typeof x !== "object") throw new TypeError(`${path} is ${kindOf(x)}`);
  // Before the prototype test below, which would otherwise call it "an Attachment" and refuse it.
  if (x instanceof Attachment) return;
  if (seen.has(x)) throw new TypeError(`${path} is a circular reference`);
  seen.add(x);
  if (Array.isArray(x)) {
    x.forEach((y, i) => check(y, `${path}[${i}]`, seen));
    return;
  }
  const proto = Object.getPrototypeOf(x);
  if (proto !== Object.prototype && proto !== null) throw new TypeError(`${path} is ${kindOf(x)}`);
  for (const [k, y] of Object.entries(x)) check(y, `${path}.${k}`, seen);
}

/**
 * The error an unserialisable value gets. Three jobs, and the first is the one that costs money:
 * the code already RAN, so re-running it repeats whatever it did to the world.
 */
export function valueError(e: unknown): string {
  const why = e instanceof Error ? e.message : String(e);
  return `[loom] your code ran to completion — its side effects have already happened, so do NOT ` +
    `re-run it. Only the RETURNED VALUE could not be delivered: ${why}. Serialisable values are ` +
    `strings, numbers, booleans, null, and plain objects/arrays of those (plus an Attachment, which ` +
    `read(path) returns for an image or a document such as a PDF). Assign ` +
    `what you need to a global (\`x = …\`) and return a serialisable view of it.`;
}
