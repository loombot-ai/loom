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
 * One conversion `encode` made instead of refusing the value, and WHERE: what the agent is told in the
 * call's `[meta]` (`coercedSummary`), so a delivered value is never silently different from the returned one.
 */
export type Coercion = { what: CoercionKind; path: string };
export type CoercionKind = "undefined -> omitted" | "undefined -> null" | "Date -> ISO string";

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
 * drops non-index properties of an array, so `files.truncated = true` on a returned array reaches nobody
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
 * **WITH `coerced` (a RETURNED value), two things whose meaning is not in doubt are CONVERTED, each pushed
 * onto `coerced` with its path** instead of costing the whole value after the code already ran — measured
 * over real-use sessions, 136 of 166 lost values were one `undefined` leaf and 2 a `Date`:
 *
 *   undefined as an object property → the key is omitted (what JSON.stringify does)
 *   undefined in an array           → null (what JSON.stringify does)
 *   a valid Date                    → its ISO string (what its own toJSON returns)
 *
 * A top-level `undefined` is still "returned nothing". Everything else is still REFUSED, naming the path:
 * a Map, Set, Error or class instance has no one JSON form, and JSON is SILENTLY lossy for exactly those
 * (`{}`, with no error at all); a function or a Promise is a bug in the body (a missing call, a missing
 * `await`), and a string marker in its place would read as data. An invalid Date is refused too: JSON
 * would make it `null`, and no ISO string exists for it.
 *
 * Without `coerced` (a worker's stdin, a task) nothing is converted: that value goes back to a caller who
 * can still fix it, so the refusal is the answer.
 */
export function encode(v: unknown, coerced?: Coercion[]): Part[] {
  if (v === undefined) return [];
  const parts: Part[] = [];
  let n = 0;
  const text = (t: string) => {
    if (!t) return;
    const last = parts[parts.length - 1];
    if (last?.type === "text") last.text += t;
    else parts.push({ type: "text", text: t });
  };
  const one = (x0: unknown, path: string): void => {
    const x = plain(x0, path, new Set(), coerced);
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
    // `for`, not `forEach`: a HOLE is an element too, and is `undefined` like any other.
    for (let i = 0; i < v.length; i++) {
      if (i > 0) text("\n");
      // An element of the LIST, so its undefined is the list's `null`, like one nested in data.
      if (v[i] === undefined && coerced) {
        coerced.push({ what: "undefined -> null", path: `value[${i}]` });
        text("null");
      } else one(v[i], `value[${i}]`);
    }
  } else one(v, "value");
  return parts;
}

/**
 * At most this many characters of `[meta] coerced` — a value with ten thousand `undefined` rows is told the
 * count and the first paths, not handed a second copy of itself.
 */
export const COERCED_META_CHARS = 240;
/** Paths named per kind of conversion before the rest are a count. */
const PATHS_NAMED = 3;

/**
 * The `[meta] coerced` line: each kind of conversion once, its count, and its first paths —
 * `2 undefined -> null at value.rows[4][1], value.rows[5][1]; 1 Date -> ISO string at value.when`.
 * `undefined` when nothing was converted, so the field is absent from the meta of every ordinary call.
 */
export function coercedSummary(
  coerced: readonly Coercion[],
  max = COERCED_META_CHARS,
): string | undefined {
  if (!coerced.length) return undefined;
  const by = new Map<CoercionKind, string[]>();
  for (const c of coerced) {
    const paths = by.get(c.what);
    if (paths) paths.push(c.path);
    else by.set(c.what, [c.path]);
  }
  const line = [...by].map(([what, paths]) => {
    const named = paths.slice(0, PATHS_NAMED).join(", ");
    const more = paths.length > PATHS_NAMED ? `, +${paths.length - PATHS_NAMED} more` : "";
    return `${paths.length} ${what} at ${named}${more}`;
  }).join("; ");
  return line.length <= max ? line : line.slice(0, max - 1) + "…";
}

/** What kind of thing this is, for an error that names the offender rather than the symptom. */
function kindOf(x: unknown): string {
  if (typeof x === "function") return "a function";
  if (typeof x === "bigint") return "a BigInt";
  if (typeof x === "symbol") return "a Symbol";
  const name = (x as { constructor?: { name?: string } })?.constructor?.name;
  return name ? `a ${name}` : typeof x;
}

/**
 * The value as JSON will see it — a COPY, plain all the way down — or a throw on the first thing JSON would
 * quietly ruin, naming WHERE it is. With `coerced`, the conversions `encode` documents are made here and
 * recorded; without it, they are refused like anything else.
 *
 * `stack` holds the objects on the path from the root to here, NOT every object seen: an object reached
 * twice by two paths (a shared row) is data JSON writes twice and is fine; only one that contains itself
 * is a cycle.
 */
function plain(x: unknown, path: string, stack: Set<object>, coerced?: Coercion[]): unknown {
  if (x === null || typeof x === "string" || typeof x === "boolean" || typeof x === "number") {
    return x;
  }
  if (coerced && x instanceof Date) {
    if (Number.isNaN(x.getTime())) throw new TypeError(`${path} is an invalid Date`);
    coerced.push({ what: "Date -> ISO string", path });
    return x.toISOString();
  }
  if (typeof x !== "object") throw new TypeError(`${path} is ${kindOf(x)}`);
  // Before the prototype test below, which would otherwise call it "an Attachment" and refuse it.
  if (x instanceof Attachment) return x;
  if (stack.has(x)) throw new TypeError(`${path} is a circular reference`);
  const isArray = Array.isArray(x);
  const proto = Object.getPrototypeOf(x);
  if (!isArray && proto !== Object.prototype && proto !== null) {
    throw new TypeError(`${path} is ${kindOf(x)}`);
  }
  stack.add(x);
  try {
    if (isArray) {
      const xs = x as unknown[];
      const out: unknown[] = [];
      for (let i = 0; i < xs.length; i++) {
        const y = xs[i];
        if (y === undefined && coerced) {
          coerced.push({ what: "undefined -> null", path: `${path}[${i}]` });
          out.push(null);
        } else out.push(plain(y, `${path}[${i}]`, stack, coerced));
      }
      return out;
    }
    const out: Record<string, unknown> = {};
    for (const [k, y] of Object.entries(x)) {
      if (y === undefined && coerced) {
        coerced.push({ what: "undefined -> omitted", path: `${path}.${k}` });
        continue;
      }
      // defineProperty, not `out[k] =`: an own key named `__proto__` (JSON.parse makes them) would
      // otherwise SET the copy's prototype instead of being a key of it.
      Object.defineProperty(out, k, {
        value: plain(y, `${path}.${k}`, stack, coerced),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return out;
  } finally {
    stack.delete(x);
  }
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
    `read(path) returns for an image or a document such as a PDF; an undefined field and a Date are ` +
    `converted, and [meta] says where). Assign ` +
    `what you need to a global (\`x = …\`) and return a serialisable view of it.`;
}
