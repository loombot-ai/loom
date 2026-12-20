// WHAT LEAVES THE MACHINE MASKED — one list, one hook, one placeholder (card t20261124-051901-6a51).
//
// `~/.loom/pii.json` (0600) is a list of `{name, literal, extra?}`: a government id, a card or bank
// number, a passport number — a value the model never needs in order to do the work. Every FORM of every
// literal is replaced by `[[masked <name>]]` in the message array the turn loop hands a provider, and
// there is ONE such place (`worker/agent.ts`, the loop's single `provider.generate` call), so a provider
// added later is covered without a line of its own. The list is read PER TURN, so a value added now is
// masked from the next turn rather than from the next run, and a list that cannot be read FAILS the turn
// instead of sending anything unmasked.
//
// NO JUDGEMENT ABOUT WHAT THE TEXT IS. Prose, code and a file path all go through the same function, and
// the consequences are the design rather than accidents. A registered value that appears in a PATH is
// masked there too (`/tmp/[[masked sin]].txt`). A tool that writes a message containing one writes
// `[[masked <name>]]` into that FILE — visible damage, and the marker is what makes it visible, which is
// why it is `[[masked` and not an invisible edit. `redactTranscript` COPIES, so the transcript on disk
// stays the true record of what was said: the mask is what leaves, not what happened.
//
// AN ATTACHMENT IS OUT OF SCOPE: an image or document block's bytes and path are left exactly as they are,
// so a value inside a pasted PDF still leaves the machine. A `reasoning` signature is left as it is too —
// it is ciphertext that is replayed, and a mask inside it is a signature the provider refuses.
//
// NOT A DEFENCE AGAINST THIS MACHINE. It protects against the MODEL PROVIDER. A compromised agent running
// beside this one can read the list with `sh`, and `~/.loom/pii.json` is 0600 for the ordinary reasons.
import { join } from "@std/path";
import { type HomeArg, homeOf } from "./home.ts";
import type { ChatMessage } from "./providers/types.ts";

/** The marker's halves, spelled once. Double square brackets because a single pair reads as a citation or
 * a markdown link label and occurs in ordinary prose, angle brackets are markup a renderer swallows, and
 * `[[masked` is the sentinel a log, a transcript or a file is grepped for. */
const OPEN = "[[masked ";
const CLOSE = "]]";

/** The joined forms ONE literal is written with, in the order they are generated. */
const JOINS = ["-", " ", ".", ""];

/** Where a number written as one bare run of digits gets its grouping, by DIGIT COUNT: 3-3-3, 3-3-4, and
 * the two card widths. A length not in this table is left as it was typed — one form, and `extra`. */
const GROUPING: Record<number, readonly number[]> = {
  9: [3, 3, 3],
  10: [3, 3, 4],
  15: [4, 6, 5],
  16: [4, 4, 4, 4],
};

/**
 * A VALUE SHORTER THAN THIS IS STORED BUT NOT MASKED (owner, 2026-12-20): it is kept so code can be handed
 * it, and it takes part in NO replacement, because a value this short would be masked inside phone
 * numbers, order ids and timestamps that are nothing to do with it. The split is deliberate: storing a short
 * password is useful, over-masking everything that contains its digits is not.
 *
 * WHAT IS COUNTED: LETTERS AND DIGITS IN ANY SCRIPT (`\p{L}`, `\p{N}`), one character each, once
 * everything that is neither is gone (`skeletonLength`). NOT ASCII: `pässwörd` is eight letters and is
 * masked, where an ASCII class counted it as six and stored it silently unmasked.
 *
 * THE CONSEQUENCE, SAID PLAINLY: `formsOf` returns NOTHING for such an entry, so this value is not replaced
 * on the way to the provider. **If code prints, returns or logs it, it reaches the transcript and the model
 * in the clear** - masking is the only thing that ever kept it out, and a short value has none. It is still
 * reachable only by a call that NAMES it (`pii:["name"]` on `repl_run`, `$NAME` in `sh`) and only while
 * the entry is flagged `agent: true` (`piiEnv`).
 */
const MIN_SKELETON = 8;

/** A bound on the alternation ONE entry can add. The four joins plus the phone shape top out at FIVE, so
 * this cannot bite today; it is here so a shape added later cannot quietly make every turn quadratic. */
const MAX_FORMS = 6;

/** A name goes inside `[[masked <name>]]`, so it is one word: a space or a bracket there breaks the very
 * marker a log is grepped for. */
const NAME = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

/** One registered value. `extra` is the escape hatch: a form nobody enumerated, taken as typed. */
export interface PiiEntry {
  name: string;
  literal: string;
  extra: string[];
  /** MAY THE AGENT USE THIS VALUE. Absent is false: a name, a card or a passport number is not something a
   * repl is given, and saying so is a person's decision, made in the page that registers the value.
   * Nothing in the masking reads this - a flagged value is masked exactly like any other. */
  agent?: boolean;
}

/** One spelling that is replaced, and the name it is replaced BY. */
export interface PiiForm {
  text: string;
  name: string;
}

/** What `loom pii add` produced: an exit code and the lines to print. A refusal is `err` and code 2, and
 * it never carries the value — the output of this verb lands in a transcript, which is one of the things
 * the feature exists to keep clean. */
export interface PiiAdd {
  code: number;
  out: string[];
  err?: string;
}

/** `<home>/.loom/pii.json`, or `undefined` when there is no home to put it under. */
export function piiPath(home?: HomeArg): string | undefined {
  const dir = homeOf(home);
  return dir ? join(dir, ".loom", "pii.json") : undefined;
}

/** The value without its separators: what MIN_SKELETON (masking) is measured against, and what the length table
 * is looked up by. */
export function skeletonOf(literal: string): string {
  return groupsOf(literal).join("");
}

/** THE SKELETON'S LENGTH IN CHARACTERS, which is what `MIN_SKELETON` counts. A string's `.length` is UTF-16
 * code units, and a letter outside the BMP (a Deseret or a mathematical letter) is TWO of them and ONE
 * character — so the count is taken over code points. */
function skeletonLength(literal: string): number {
  return [...skeletonOf(literal)].length;
}

/** The literal as typed, split on everything that is not a letter or a digit — dashes, spaces, dots and
 * the parentheses of a phone number alike, so one value typed five ways registers the same forms.
 *
 * A LETTER OR A DIGIT IN ANY SCRIPT (`\p{L}`, `\p{N}`, the `u` flag), which is what the line above has always
 * SAID and what the ASCII class it used to be did not DO: `pässwörd` was three groups and six characters, so a
 * password long enough to mask was stored and silently NOT masked. For ASCII the two classes are the same set
 * — `_`, `-`, `!` and a space are separators in both — so nothing in the ASCII behaviour moved.
 *
 * ONE SPLIT FOR BOTH JOBS: the skeleton `MIN_SKELETON` counts (`skeletonOf`) and the groups `formsOf` joins are
 * the same groups, so the count and the forms cannot come to disagree about what a separator is. */
function groupsOf(literal: string): string[] {
  return literal.split(/[^\p{L}\p{N}]+/u).filter((g) => g.length > 0);
}

/** The groups to join: as typed, or — for one bare run of digits — by its length (`GROUPING`). */
function groupsFor(literal: string): string[] {
  const typed = groupsOf(literal);
  if (typed.length !== 1) return typed;
  const sizes = /^[0-9]+$/.test(typed[0]) ? GROUPING[typed[0].length] : undefined;
  if (!sizes) return typed;
  const out: string[] = [];
  let at = 0;
  for (const n of sizes) {
    out.push(typed[0].slice(at, at + n));
    at += n;
  }
  return out;
}

/** Every spelling one entry is replaced as: the joins, the parenthesised phone shape when the first group
 * is three digits, then `extra` verbatim. */
export function formsOf(entry: PiiEntry): string[] {
  // SHORTER THAN MIN_SKELETON: NO FORMS AT ALL, and none from `extra` either - an extra is one more spelling of
  // THIS value, and a value that is not masked is not masked in any spelling of it. Everything that reads the
  // list ends up here (`piiForms`, `piiRows`, `registeredLines`), so ONE `if` is the whole of the rule: a short
  // value is stored, is handed to code that names it, and is replaced nowhere - so if code prints it, it
  // reaches the transcript and the model in the clear (see `MIN_SKELETON`).
  if (skeletonLength(entry.literal) < MIN_SKELETON) return [];
  const groups = groupsFor(entry.literal);
  const generated: string[] = [];
  for (const join of JOINS) generated.push(groups.join(join));
  // "(415) 555-0100" is how a North American number is written on a form, and it is the one shape the
  // four joins cannot make.
  if (groups.length >= 2 && /^[0-9]{3}$/.test(groups[0])) {
    generated.push("(" + groups[0] + ") " + groups.slice(1).join("-"));
  }
  const forms: string[] = [];
  for (const text of generated) {
    if (text && forms.length < MAX_FORMS && !forms.includes(text)) forms.push(text);
  }
  // The escape hatch, taken as typed: an extra is a FORM, not a literal to expand again — expanding it
  // would make a person's own spelling the one that did not match.
  for (const extra of entry.extra) {
    const text = extra.trim();
    if (text && !forms.includes(text)) forms.push(text);
  }
  return forms;
}

/**
 * ONE ENTRY AS A PERSON MAY SEE IT: the name, the marker that replaces it, and the SHAPE of every form.
 *
 * It is the private-info page's whole vocabulary (`loombot/routes.ts` `/pii`), and it lives here rather than
 * there because the page may not own a rule: the shapes come from `formsOf` (the joins and the length table)
 * through `shapeOf` (which characters are separators), so a page that drew its own would be the second copy
 * that drifts the first time a shape is added. `literal` IS NOT IN THIS SHAPE AT ALL — not masked, not
 * shortened, absent — so a caller cannot print a value it was never handed.
 */
export interface PiiRow {
  readonly name: string;
  readonly placeholder: string;
  readonly shapes: readonly string[];
  /** Whether the agent may use this value - what the page's checkbox shows. */
  readonly agent: boolean;
}

/** The rows a page may draw: every entry, its marker, and the shape of each of its forms. */
export function piiRows(entries: readonly PiiEntry[]): PiiRow[] {
  return entries.map((entry) => ({
    name: entry.name,
    placeholder: OPEN + entry.name + CLOSE,
    // EMPTY FOR A SHORT VALUE (`formsOf`): it is stored and handed to code, and it is not masked, so there is
    // no shape to draw and the page says so.
    shapes: formsOf(entry).map(shapeOf),
    agent: entry.agent === true,
  }));
}

/** The whole list as one alternation: a form registered by two entries belongs to the first. */
export function piiForms(entries: readonly PiiEntry[]): PiiForm[] {
  const named = new Map<string, string>();
  for (const entry of entries) {
    for (const text of formsOf(entry)) if (!named.has(text)) named.set(text, entry.name);
  }
  return [...named].map(([text, name]) => ({ text, name }));
}

/**
 * `text` with every form replaced by `[[masked <name>]]`.
 *
 * **A match whose neighbours are DIGITS is left alone**, and that is the whole of the containment rule: a
 * registered `12345678` inside `1234567899` is part of a different number, and masking it would both
 * corrupt that number and leave the real one there. Runs on the ORIGINAL text, so the sweep order cannot
 * change the answer, and the placeholder itself is never a form (it holds no registered spelling), which
 * is what makes a second pass a no-op.
 */
export function redactText(text: string, forms: readonly PiiForm[]): string {
  if (!text || !forms.length) return text;
  const hits: { start: number; end: number; name: string }[] = [];
  for (const form of forms) {
    let at = text.indexOf(form.text);
    while (at >= 0) {
      hits.push({ start: at, end: at + form.text.length, name: form.name });
      at = text.indexOf(form.text, at + 1);
    }
  }
  if (!hits.length) return text;
  // At the same start the LONGEST wins: "123-456-7890" must not be half-replaced by a shorter form that
  // begins at the same character.
  hits.sort((a, b) => a.start - b.start || b.end - a.end);
  let out = "";
  let at = 0;
  for (const hit of hits) {
    if (hit.start < at) continue;
    if (isDigit(text[hit.start - 1]) || isDigit(text[hit.end])) continue;
    out += text.slice(at, hit.start) + OPEN + hit.name + CLOSE;
    at = hit.end;
  }
  return at === 0 ? text : out + text.slice(at);
}

function isDigit(c: string | undefined): boolean {
  return c !== undefined && c >= "0" && c <= "9";
}

/** A message's `content`: a string, or its blocks with every TEXT block replaced and everything else —
 * an image's bytes, a document's name, a path — handed through exactly as it came. */
function redactContent(content: unknown, forms: readonly PiiForm[]): unknown {
  if (typeof content === "string") return redactText(content, forms);
  if (!Array.isArray(content)) return content;
  return content.map((block) =>
    block && typeof block === "object" && block.type === "text" && typeof block.text === "string"
      ? { ...block, text: redactText(block.text, forms) }
      : block
  );
}

/** Strings, wherever they sit in a JSON value, and nothing else: a placeholder is not a number, so a
 * number left alone is a JSON document that still parses — which is what makes an argument list replays
 * rather than a refusal. */
function redactDeep(value: unknown, forms: readonly PiiForm[]): unknown {
  if (typeof value === "string") return redactText(value, forms);
  if (Array.isArray(value)) return value.map((v) => redactDeep(v, forms));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, v] of Object.entries(value)) out[key] = redactDeep(v, forms);
    return out;
  }
  return value;
}

/** A stored tool call's `arguments`, which is JSON TEXT in the transcript. Walked as JSON where it is
 * JSON, so a mask lands in a string VALUE and the document still parses; already-broken JSON is masked as
 * text, because nothing can make it worse. */
function redactArguments(raw: string, forms: readonly PiiForm[]): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return redactText(raw, forms);
  }
  if (!parsed || typeof parsed !== "object") return redactText(raw, forms);
  const after = JSON.stringify(redactDeep(parsed, forms));
  // Byte-identical when nothing matched: the prefix the model already cached stays the prefix it wrote.
  return after === JSON.stringify(parsed) ? raw : after;
}

function redactMessage(message: ChatMessage, forms: readonly PiiForm[]): ChatMessage {
  const out: ChatMessage = { ...message };
  out.content = redactContent(message.content, forms);
  if (Array.isArray(message.tool_calls)) {
    out.tool_calls = message.tool_calls.map((call) => {
      const fn = call?.function;
      if (!fn || typeof fn.arguments !== "string") return call;
      return { ...call, function: { ...fn, arguments: redactArguments(fn.arguments, forms) } };
    });
  }
  const reasoning = message.reasoning;
  if (reasoning && typeof reasoning === "object") {
    out.reasoning = {
      ...reasoning,
      ...(typeof reasoning.text === "string" ? { text: redactText(reasoning.text, forms) } : {}),
      // Readable thinking is text. `signature` and a `redacted_thinking` block's `data` are NOT: they are
      // ciphertext replayed to the provider, and a mask inside one is a turn that gets refused.
      ...(Array.isArray(reasoning.blocks)
        ? {
          blocks: reasoning.blocks.map((block: ChatMessage) =>
            block?.type === "thinking" && typeof block.thinking === "string"
              ? { ...block, thinking: redactText(block.thinking, forms) }
              : block
          ),
        }
        : {}),
    };
  }
  // A tool result's metadata reaches the model as a line of JSON (`providers/tool_meta.ts`), so its
  // strings are text like any other and its numbers are left as numbers.
  if (message.meta !== undefined) out.meta = redactDeep(message.meta, forms);
  return out;
}

/** `messages` as a provider may see it. A COPY — the transcript stays the record of what was said — and
 * the array itself when there is nothing registered, so a run with no list is byte-for-byte the run that
 * was there before this file existed. */
export function redactTranscript(
  messages: readonly ChatMessage[],
  forms: readonly PiiForm[],
): ChatMessage[] {
  if (!forms.length) return messages as ChatMessage[];
  return messages.map((message) => redactMessage(message, forms));
}

/**
 * THE HOOK'S ONE CALL: the message array a provider is handed, with this machine's list applied.
 *
 * `home` is the run's (a `Rollout`'s `home`, `../home.ts` `HomeArg`), so a test names the list it means
 * instead of moving the process-wide HOME — the same rule every other reader of home follows.
 */
export function piiMask(messages: readonly ChatMessage[], home?: HomeArg): ChatMessage[] {
  const path = piiPath(home);
  return redactTranscript(messages, path ? piiForms(piiRead(path)) : []);
}

/** The list at `path`, `[]` when there is no file. A malformed file THROWS: a half-read list is a turn
 * that would send what this exists to keep, and a sentence naming the entry is a person's fix. */
export function piiRead(path: string): PiiEntry[] {
  let text: string;
  try {
    text = Deno.readTextFileSync(path);
  } catch (e) {
    if (e instanceof Deno.errors.NotFound) return [];
    throw new Error(path + ": cannot be read: " + why(e));
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    throw new Error(path + ": is not JSON: " + why(e));
  }
  if (!Array.isArray(raw)) {
    throw new Error(path + ": must be an array of {name, literal} entries, not " + describe(raw));
  }
  const entries: PiiEntry[] = [];
  raw.forEach((value, i) => {
    const where = path + ": entry " + (i + 1);
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new Error(where + " must be {name, literal}, not " + describe(value));
    }
    const o = value as Record<string, unknown>;
    for (const field of Object.keys(o)) {
      if (field !== "name" && field !== "literal" && field !== "extra" && field !== "agent") {
        throw new Error(
          where + "." + field + ": unknown field — an entry holds name, literal, extra and agent",
        );
      }
    }
    const name = o.name;
    if (typeof name !== "string" || !NAME.test(name)) {
      throw new Error(
        where + ".name: " + describe(name) +
          " is not a name — letters, digits, - and _ only, because the name goes inside [[masked …]]",
      );
    }
    if (entries.some((e) => e.name === name)) {
      throw new Error(where + ".name: " + name + " is registered twice — one name, one value");
    }
    const literal = o.literal;
    if (typeof literal !== "string") throw new Error(where + ".literal must be a string");
    // NO LENGTH REFUSAL AT THE READ: a short value is a registered value that is not masked (`formsOf`).
    const extra = o.extra;
    if (
      extra !== undefined && (!Array.isArray(extra) || extra.some((x) => typeof x !== "string"))
    ) {
      throw new Error(where + ".extra must be an array of strings");
    }
    const agent = o.agent;
    if (agent !== undefined && typeof agent !== "boolean") {
      throw new Error(where + ".agent must be true or false");
    }
    const forms = (extra ?? []) as string[];
    const blank = forms.findIndex((f) => !f.trim());
    if (blank >= 0) {
      throw new Error(
        where + ".extra[" + blank + "] is empty — remove it, an empty form matches everywhere",
      );
    }
    entries.push({
      name,
      literal,
      extra: forms.map((f) => f.trim()),
      ...(agent === true ? { agent: true } : {}),
    });
  });
  return entries;
}

function writeEntries(path: string, entries: readonly PiiEntry[]): void {
  const named = entries.map((entry) => ({
    name: entry.name,
    literal: entry.literal,
    ...(entry.extra.length ? { extra: entry.extra } : {}),
    ...(entry.agent === true ? { agent: true } : {}),
  }));
  const cut = path.lastIndexOf("/");
  if (cut > 0) Deno.mkdirSync(path.slice(0, cut), { recursive: true });
  Deno.writeTextFileSync(path, JSON.stringify(named, null, 2) + "\n", { mode: 0o600 });
  // 0600 on CREATE is not 0600 after a file that already existed is rewritten, so the mode is stated
  // every time rather than trusted.
  try {
    Deno.chmodSync(path, 0o600);
  } catch {
    // A filesystem that cannot hold the mode is not a reason to lose the value a person just registered.
  }
}

/** The refusal for a name that cannot go inside `[[masked <name>]]`. ONE COPY: `addPii` and `editPii` make the
 * same refusal because it is the same rule, and a second copy is the one that drifts. */
function refuseName(name: string): PiiAdd {
  return {
    code: 2,
    out: [],
    err: "pii: " + JSON.stringify(name) +
      " is not a name — use letters, digits, - and _ only, so the name can be shown as [[masked " +
      name.trim() + "]] in place of your value. Nothing was written.",
  };
}

/** The refusal for a literal that is not a value: nothing left once the separators are gone. A SHORT value
 * is NOT refused - it is stored and not masked (`formsOf`, `MIN_SKELETON`) - and neither writer draws a
 * length line of its own, so there is no second copy of the rule. */
function refuseLiteral(literal: string): PiiAdd | undefined {
  if (!skeletonOf(literal).length) {
    return {
      code: 2,
      out: [],
      err:
        "pii: there is no value there — nothing is left once the separators are gone. Nothing was written.",
    };
  }
  return undefined;
}

/** The refusal for a name another entry already has — one name, one value. ONE COPY, for `refuseName`'s reason. */
function refuseDuplicate(name: string, path: string): PiiAdd {
  return {
    code: 2,
    out: [],
    err: "pii: " + name + " is already registered in " + path +
      ". One name, one value — remove it first if you mean to replace it.",
  };
}

/** What a successful write prints: the name, where it is, and the SHAPE of each form - never a digit.
 * A value too short to mask says so instead of claiming a marker it would never leave as. */
function registeredLines(name: string, path: string, literal: string, extra: string[]): string[] {
  const forms = formsOf({ name, literal, extra });
  // ABOVE MIN_SKELETON'S DIGITS ARE NEVER PRINTED; BELOW IT THERE IS NO SHAPE TO SHAPE, so the line names the
  // fact instead: this value is stored and handable to code, and it is NOT masked.
  if (forms.length === 0) {
    return [
      "pii: " + name + " is registered in " + path +
      " (0600) and is NOT masked - it is shorter than " +
      MIN_SKELETON +
      " characters once its separators are gone, and masking it would eat the numbers around it.",
      // THE CONSEQUENCE IN THE OUTPUT ITSELF, because this line lands in a transcript.
      "     NOTHING is replaced: if code prints or returns this value, it reaches the transcript and the model" +
      " in the clear. It is reachable only by a call that names it (pii:[" + JSON.stringify(name) +
      "]) and only while the entry is flagged agent: true.",
    ];
  }
  return [
    "pii: " + name + " is registered in " + path + " (0600) and leaves as " + OPEN + name + CLOSE,
    // No count: the number of forms is not a secret, but an output where ANY digit is a bug is one a
    // reader can check with their eye, and a transcript gets the stricter version.
    "     forms, every character but a separator shown as #:",
    ...forms.map((form) => "       " + shapeOf(form)),
  ];
}

/**
 * `loom pii add <name> <literal>` — the writer, and one of the two verbs that change a value.
 *
 * What it prints is the SHAPE of each form, never its digits (see `PiiAdd`). There is no `list`, no `rm`
 * and no preview: a list would print the values into a transcript and a remove would leave the value in
 * whatever was already sent.
 */
export function addPii(
  name: string,
  literal: string,
  path: string,
  extra: string[] = [],
  agent = false,
): PiiAdd {
  if (!NAME.test(name)) return refuseName(name);
  const refused = refuseLiteral(literal);
  if (refused) return refused;
  const entries = piiRead(path);
  if (entries.some((e) => e.name === name)) return refuseDuplicate(name, path);
  const fields = extra.map((f) => f.trim()).filter((f) => f);
  writeEntries(path, [...entries, {
    name,
    literal,
    extra: fields,
    ...(agent ? { agent: true } : {}),
  }]);
  return { code: 0, out: registeredLines(name, path, literal, fields) };
}

/**
 * `editPii` — a registered value, CORRECTED IN PLACE: its name (a rename), its literal (a replacement), or both.
 *
 * WHY IT EXISTS. The sensitive block's rows carry `edit`, and the two things a person gets wrong about a value
 * are its NAME (`sin` when they meant `sin-bc`) and the digits themselves. Without this, fixing either one
 * meant delete-then-add, and for the moment between the two the machine has no value registered under that
 * name - a turn sent in that window carries the value in the clear. One write, one window that does not exist.
 *
 * **AN ABSENT OR EMPTY LITERAL IS A RENAME, AND KEEPS THE VALUE.** That is a rule about the page as much as
 * about this file: a value is never drawn again once it is saved, so the editor's value box can only ever be
 * empty - and an empty box must mean "leave it as it is", never "replace it with nothing". `undefined` and `""`
 * are therefore the same answer.
 *
 * AND THE RULES ARE `addPii`'s, not a second copy of them: the name's alphabet, the length table, the
 * duplicate - because a rename onto a name another entry already has would leave one
 * marker standing for two values and the masking ambiguous. A page owns none of it (`loombot/pii_api.ts`).
 */
export function editPii(
  from: string,
  to: string,
  literal: string | undefined,
  path: string,
  extra: string[] = [],
  agent?: boolean,
): PiiAdd {
  if (!NAME.test(to)) return refuseName(to);
  let entries: PiiEntry[];
  try {
    entries = piiRead(path);
  } catch (e) {
    return { code: 2, out: [], err: e instanceof Error ? e.message : String(e) };
  }
  const at = entries.findIndex((entry) => entry.name === from);
  if (at < 0) {
    return {
      code: 2,
      out: [],
      err: "pii: there is no value registered as " + JSON.stringify(from) + " in " + path +
        ". Nothing was changed.",
    };
  }
  if (to !== from && entries.some((entry) => entry.name === to)) return refuseDuplicate(to, path);
  const was = entries[at];
  let next: PiiEntry;
  const flag = agent === undefined ? was.agent === true : agent;
  if (literal === undefined || literal === "") {
    next = { name: to, literal: was.literal, extra: was.extra, ...(flag ? { agent: true } : {}) };
  } else {
    const refused = refuseLiteral(literal);
    if (refused) return refused;
    next = {
      name: to,
      literal,
      extra: extra.map((f) => f.trim()).filter((f) => f),
      ...(flag ? { agent: true } : {}),
    };
  }
  writeEntries(path, entries.map((entry, i) => (i === at ? next : entry)));
  return { code: 0, out: registeredLines(next.name, path, next.literal, next.extra) };
}

/**
 * One form with every character but a separator replaced: the shape, and not the value.
 *
 * EXPORTED SINCE 2026-11-24, because the private-info page shows the shapes and it may not compute them: a
 * second copy of "which characters are separators" is a second answer to what a value is, and the two would
 * drift the first time a shape is added here. The page renders what this returns and owns no rule at all.
 */
export function shapeOf(form: string): string {
  return form.replace(/[^- .()]/g, "#");
}

/**
 * `removePii` — forget one registered value, by name. The private-info page's delete, and the ONLY second
 * writer there is.
 *
 * WHY A REMOVE EXISTS HERE WHEN `addPii` SAID IT NEVER WOULD: the value is in a file that is read on every
 * turn, and a person who registered the wrong number had no press anywhere in the product that took it back
 * — the file had to be edited by hand, at 0600, on a machine an agent can `cat`. The page is the press, and
 * this is what it calls so the list has one writer rather than two.
 *
 * IT FORGETS FORWARD AND SAYS SO. A removal cannot un-send what was already sent, so this returns the entry
 * it removed and never a promise; the CLI's own words ("a remove would leave the value in whatever was
 * already sent") are still true, and the page does not repeat them: what a person CAN do is what a page says.
 *
 * AN UNKNOWN NAME IS A REFUSAL AND NOT AN EMPTY SUCCESS: a second press on a delete (a reload, a double
 * click) must not read as "deleted something".
 */
export function removePii(name: string, path: string): PiiAdd {
  let entries: PiiEntry[];
  try {
    entries = piiRead(path);
  } catch (e) {
    return { code: 2, out: [], err: e instanceof Error ? e.message : String(e) };
  }
  const at = entries.findIndex((entry) => entry.name === name);
  if (at < 0) {
    return {
      code: 2,
      out: [],
      err: "pii: there is no value registered as " + JSON.stringify(name) + " in " + path +
        ". Nothing was removed.",
    };
  }
  const [gone] = entries.slice(at, at + 1);
  writeEntries(path, [...entries.slice(0, at), ...entries.slice(at + 1)]);
  return { code: 0, out: ["pii: " + gone.name + " is no longer registered in " + path] };
}

const PII_USAGE = [
  "usage: loom pii add <name> <literal>",
  "",
  "Register a value that must never leave this machine: a government id, a card or bank number, a",
  "passport number. It goes into ~/.loom/pii.json (0600), and every way it is normally written —",
  "dashes, spaces, dots, none at all, or a parenthesised phone number — is replaced by",
  "[[masked <name>]] in what the model is sent. A value shorter than 8 characters once its separators",
  "are gone is STORED AND NOT MASKED: nothing is replaced, because masking a value that short would eat",
  "the phone numbers, order ids and timestamps around it - so if code prints or returns it, it reaches",
  "the transcript and the model in the clear. Code reads it only by naming it (pii:[...], agent: true).",
  "",
  "The list is read on every turn, so a value added now is masked from the next one. What is printed",
  "back is the SHAPE of each form, never its digits. A form nobody enumerated goes in the file's",
  "extra array.",
].join("\n");

/** `loom pii …`, answered before the flag parse and before a provider is resolved: it is a question about
 * a FILE, and the machine that needs it is often one with no model configured at all. */
export function piiCommand(argv: string[], path?: string): number {
  if (argv.length === 0 || argv.includes("--help") || argv.includes("-h")) {
    console.log(PII_USAGE);
    return 0;
  }
  if (argv[0] !== "add") {
    console.error(
      "loom pii has one verb, add — `loom pii add <name> <literal>`. A value is never printed back.",
    );
    return 2;
  }
  if (argv.length !== 3) {
    console.error(PII_USAGE);
    return 2;
  }
  const at = path ?? piiPath();
  if (!at) {
    console.error(
      "pii: there is no HOME on this machine, so there is no ~/.loom/pii.json to write and no list a " +
        "turn could read. Nothing was written.",
    );
    return 2;
  }
  try {
    const result = addPii(argv[1], argv[2], at);
    for (const line of result.out) console.log(line);
    if (result.err) console.error(result.err);
    return result.code;
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    return 2;
  }
}

function why(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function describe(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "an array";
  return typeof value;
}

/**
 * THE NAMES A REPL MAY HAVE, AS ENVIRONMENT VARIABLES - or the sentence that says why it may not.
 *
 * Three refusals, and each is a decision rather than a defence:
 *   - THE NAME MUST BE A SHELL VARIABLE (`[A-Za-z_][A-Za-z0-9_]*`): `$Some-ID` is not a variable in `sh`,
 *     so injecting it would put a value where nothing can name it. The value is NOT renamed to fit.
 *   - IT MUST BE REGISTERED: a name nobody registered is a typo, not an empty variable.
 *   - IT MUST BE FLAGGED `agent: true` - the person who stored the value said the agent may use it.
 *
 * NOTHING HERE IS A DEFENCE AGAINST THE MACHINE: `sh` can read the file, and `fetch` can carry out what
 * `Deno.env.get` returns. THIS IS A CONSENT RECORD, NOT A BOUNDARY: `agent: true` says "code may use this
 * value", and a value that is printed, returned or logged is written in the clear to the repl's stdout /
 * stderr log and to `trace.jsonl` (which is uploaded when the person has consented to it) - masking is on
 * the way to the PROVIDER only. A shell worker, an MCP server and a sub-agent do NOT inherit these
 * variables: each repl gets its own from its own creating call. A run with `sh` off is not spared either -
 * the body still reads the variable and `fetch` is allowed.
 */
export const PII_VAR_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

export function piiEnv(
  names: readonly string[],
  path: string,
): { vars: Record<string, string>; refused?: string } {
  let entries: PiiEntry[];
  try {
    entries = piiRead(path);
  } catch (e) {
    return { vars: {}, refused: e instanceof Error ? e.message : String(e) };
  }
  const vars: Record<string, string> = {};
  for (const name of names) {
    if (!PII_VAR_NAME.test(name)) {
      return {
        vars: {},
        refused: "pii: " + JSON.stringify(name) +
          " is not a shell variable name (letters, digits and _ only," +
          " not starting with a digit) — it cannot be handed to a repl as an environment variable",
      };
    }
    const entry = entries.find((e) => e.name === name);
    if (entry === undefined) {
      return { vars: {}, refused: "pii: there is no value registered as " + JSON.stringify(name) };
    }
    if (entry.agent !== true) {
      return {
        vars: {},
        refused: "pii: " + JSON.stringify(name) +
          " is not marked as usable by the agent — its `agent` flag is off",
      };
    }
    vars[name] = entry.literal;
  }
  return { vars };
}

/**
 * THE NAMES THE AGENT MAY NAME: every entry whose `agent` flag is on, in file order.
 *
 * This is what a repl's environment carries as `PII_KEYS` - the answer to "which values may I ask for?" before
 * the agent has asked for any. A name is not a secret (`piiRows` draws every one on the private-info page);
 * the literal never leaves this file except through `piiEnv`, and only after the same flag said yes. A list
 * that cannot be read is an EMPTY list here - a repl still starts, and `piiEnv` is where a malformed file is
 * loud.
 */
export function piiAgentNames(path: string): string[] {
  try {
    return piiRead(path).filter((e) => e.agent === true).map((e) => e.name);
  } catch {
    return [];
  }
}
