// WHAT LEAVES THE MACHINE MASKED — one list, one hook, one placeholder (card t20261124-051901-6a51).
//
// `~/.loom/pii.json` (0600) is a list of `{name, literal, agent?}`: a government id, a card or bank
// number, a passport number — a value the model never needs in order to do the work. `literal` is what
// the person typed, trimmed, and every SPELLING of it is replaced by `[[masked <name>]]` WHEN A MESSAGE
// ENTERS THE TRANSCRIPT (`worker/agent.ts` `#push`) - ONE place, so a provider added later is covered
// without a line of its own. ONE RULE, EVERY ROLE: no message is exempt, and only a message's `content`
// text blocks and its `meta` are touched (a `reasoning` signature is ciphertext and is replayed as it
// came). The list is read per message, so a value added now is masked from the next message, and a list
// that cannot be read THROWS rather than storing or sending anything unmasked.
//
// NO JUDGEMENT ABOUT WHAT THE TEXT IS. Prose, code and a file path all go through the same function, and
// the consequences are the design rather than accidents. A registered value that appears in a PATH is
// masked there too (`/tmp/[[masked sin]].txt`). A tool that writes a message containing one writes
// `[[masked <name>]]` into that FILE — visible damage, and the marker is what makes it visible, which is
// why it is `[[masked` and not an invisible edit. THE TRANSCRIPT HOLDS THE MARKER, not only the request:
// what is stored is what was sent, so the prefix a prompt cache holds stays stable, and the trace that
// can be uploaded holds `[[masked <name>]]` instead of the value. ACCEPTED LOSS: the transcript is no
// longer a record of what was said, and a value registered after it is already in the transcript stays
// in the clear there.
//
// AN ATTACHMENT IS OUT OF SCOPE: an image or document block's bytes and path are left exactly as they
// are, so a value inside a pasted PDF still leaves the machine. A `reasoning` SIGNATURE is left as it is
// too — it is ciphertext replayed to the provider, and a mask inside it is a signature the provider
// refuses.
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

/** THE TWO JOINS A GROUPED SPELLING IS WRITTEN WITH: the dash and the space. Nothing else is invented - a
 * dotted or parenthesised spelling is not a variant. */
const JOINS = ["-", " "];

/** THE GROUPINGS A BARE RUN OF DIGITS IS WRITTEN WITH, BY DIGIT COUNT - EVERY grouping that length has,
 * each emitted joined with a dash and with a space: a 9-digit SIN is 3-3-3 and also 3-2-4
 * (`123-456-789` and `123-45-6789`), a 10-digit phone 3-3-4, and 15 and 16 the two card widths. A length
 * not in this table has NO grouped spelling. */
const GROUPING: Record<number, readonly (readonly number[])[]> = {
  9: [[3, 3, 3], [3, 2, 4]],
  10: [[3, 3, 4]],
  15: [[4, 6, 5]],
  16: [[4, 4, 4, 4]],
};

/**
 * THE FLOOR A VALUE MUST REACH TO BE MASKED, in CHARACTERS of its canonical form - the value with the
 * separators `- . ( )` and whitespace removed - COUNTED IN CODE POINTS: EIGHT for a run of digits, SIX
 * for anything else. ITS ONE PURPOSE: a short number must not be masked inside the phone numbers, order
 * ids and timestamps that have nothing to do with it.
 *
 * SIX FOR ANYTHING THAT IS NOT A NUMBER over-masks rather than leaking: a word-like value such as
 * `config` is replaced wherever that word occurs in prose.
 *
 * THE CONSEQUENCE, SAID PLAINLY: a value under the floor has no form at all, so it is not replaced on
 * the way into the transcript. **If code prints, returns or logs it, it reaches the transcript and the
 * model in the clear** - masking is the only thing that ever kept it out. It is still reachable only by
 * a call that NAMES it (`pii:["name"]` on `repl_run`, `$NAME` in `sh`) and only while the entry is
 * flagged `agent: true` (`piiEnv`).
 */
const MIN_DIGIT_FORM_CHARS = 8;
const MIN_WORD_FORM_CHARS = 6;

/** A name goes inside `[[masked <name>]]` (so it is one word) AND becomes the environment variable
 * `LOOM_PI_<name>` when it is handed to code (`piiEnv`), so it is an environment variable name: letters,
 * digits and _, not starting with a digit. ONE rule for every name, and `config.ts` uses this same one for
 * a `keyEntry`. */
export const PII_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** The name rule BEFORE 0.3.22: `-` allowed, a leading digit allowed. */
const OLD_PII_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

/**
 * A name as it is used now: itself when it fits `PII_NAME`; a name that fit the OLD rule RENAMED (`-`
 * becomes `_`, a leading digit gets a `_` in front); `undefined` for a name no rule allowed. A list or a
 * provider config written before 0.3.22 is read this way rather than refused, because refusing it failed
 * every session at its start. In memory only: the next `loom pii` write stores the new names. ONE copy,
 * so a pii entry and the `keyEntry` that names it cannot rename apart.
 */
export function piiName(name: string): string | undefined {
  if (PII_NAME.test(name)) return name;
  if (OLD_PII_NAME.test(name)) return name.replaceAll("-", "_").replace(/^(?=[0-9])/, "_");
  return undefined;
}

/** One registered value. `literal` is what the person typed, trimmed - the one thing kept; every other
 * spelling is an interpretation of it (`variantsOf`). */
export interface PiiEntry {
  name: string;
  literal: string;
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

/** THE CANONICAL FORM OF A VALUE: what the person typed, trimmed and composed (NFC), with the separators a
 * shape draws as themselves - `-`, `.`, `(`, `)` and whitespace - removed. Every spelling of a value has
 * the same canonical form, so the floor is measured on it, once. */
function canonicalOf(literal: string): string {
  return literal.trim().normalize("NFC").replace(/[\s.()-]+/g, "");
}

/** A VALUE THAT IS A NUMBER: a run of digits, with an optional leading `+` (a country code). ONE COPY:
 * the floor (`floorOf`) and the canonical/grouping gate (`spellingsOf`) use this same test, so they
 * cannot drift. */
const NUMERIC = /^\+?[0-9]+$/;

/** THE FLOOR A VALUE MUST REACH, by whether its canonical form is a number (`NUMERIC`). ONE COPY: `formsOf`
 * measures a value against it, and the line a write prints names it. */
function floorOf(canonical: string): number {
  return NUMERIC.test(canonical) ? MIN_DIGIT_FORM_CHARS : MIN_WORD_FORM_CHARS;
}

/**
 * EVERY SPELLING OF A VALUE, each once and in order:
 *
 *   1. THE VALUE AS TYPED (trimmed), FIRST - it is what was stored, and the one spelling no rule makes;
 *   2. ONLY WHEN THE CANONICAL FORM IS A NUMBER (`NUMERIC`, digits with an optional leading `+`), that
 *      CANONICAL form when it differs, and when the DIGIT count (a leading `+` is not counted) is in
 *      `GROUPING`, EVERY grouping that length has, each joined with a dash and with a space (a 9-digit SIN
 *      is 3-3-3 AND 3-2-4).
 *
 * THE CANONICAL FORM AND THE GROUPING TABLE ARE FOR NUMBERS: a NUMBER is masked in its flat and grouped
 * spellings; a value that is NOT a number, such as an API key `sk-ant-api03-xxxx` or a word typed with
 * dashes or spaces, is masked as typed (trimmed) AND in its other normalisation form (NFC and NFD) - the
 * text may be in that one (#69) - and only the matched run is replaced, never the rest of the text rewritten.
 */
export function variantsOf(literal: string): string[] {
  return spellingsOf(literal, canonicalOf(literal));
}

/** `variantsOf`, with the canonical form already in hand: `formsOf` measures it before it comes here. The
 * canonical form and `GROUPING` apply ONLY when the canonical form is a number (`NUMERIC`, an optional
 * leading `+`); otherwise the typed (trimmed) value and its other normalisation form are the list. */
function spellingsOf(literal: string, canonical: string): string[] {
  const out: string[] = [];
  const add = (text: string) => {
    if (text && !out.includes(text)) out.push(text);
  };
  add(literal.trim());
  if (!NUMERIC.test(canonical)) {
    add(literal.trim().normalize("NFC"));
    add(literal.trim().normalize("NFD"));
    return out;
  }
  add(canonical);
  const digits = canonical.startsWith("+") ? canonical.slice(1) : canonical;
  for (const sizes of GROUPING[digits.length] ?? []) {
    const groups: string[] = [];
    let at = 0;
    for (const n of sizes) {
      groups.push(digits.slice(at, at + n));
      at += n;
    }
    for (const join of JOINS) add(groups.join(join));
  }
  return out;
}

/** The spellings of ONE entry that are actually replaced: every variant when the CANONICAL form reaches
 * the floor, and none when it does not - ONE check, because every variant has the same canonical form.
 * THE FLOOR IS MEASURED ON THE CANONICAL FORM, composed, so the stored form cannot move a value over it.
 * Everything that reads the list ends up here (`piiForms`, `piiRows`, `registeredLines`). */
export function formsOf(entry: PiiEntry): string[] {
  const canonical = canonicalOf(entry.literal);
  if ([...canonical].length < floorOf(canonical)) return [];
  return spellingsOf(entry.literal, canonical);
}

/**
 * ONE ENTRY AS A PERSON MAY SEE IT: the name, the marker that replaces it, and the SHAPE of every form.
 *
 * It is the private-info page's whole vocabulary (`loombot/routes.ts` `/pii`), and it lives here rather than
 * there because the page may not own a rule: the shapes come from `formsOf` (`variantsOf` and the length table)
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
    // ONE LINE PER DISTINCT SHAPE: a value's NFC and NFD spellings draw the same shape once composed.
    shapes: [...new Set(formsOf(entry).map((form) => shapeOf(form.normalize("NFC"))))],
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
 * **A MATCH WITH A DIGIT BESIDE IT IS LEFT ALONE ONLY WHERE THE FORM'S OWN EDGE IS A DIGIT TOO**, and that
 * is the whole of the containment rule: a registered `12345678` inside `1234567899` is part of a different
 * number, and masking it would both corrupt that number and leave the real one there. A form edged with a
 * letter or punctuation is not part of any number, so a digit beside it does not stop the mask. Runs on the
 * ORIGINAL text, so the sweep order cannot change the answer, and the placeholder itself is never a form (it
 * holds no registered spelling), which is what makes a second pass a no-op.
 */
export function redactText(text: string, forms: readonly PiiForm[]): string {
  if (!text || !forms.length) return text;
  const hits: { start: number; end: number; name: string; form: string }[] = [];
  for (const form of forms) {
    let at = text.indexOf(form.text);
    while (at >= 0) {
      hits.push({ start: at, end: at + form.text.length, name: form.name, form: form.text });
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
    // THE CONTAINMENT RULE, AND ONLY AT THE FORM'S OWN EDGES: a digit beside a form whose edge is a digit is
    // the form sitting inside a longer number; a digit beside a form that ENDS in `!` or begins with a letter
    // is just a digit in the same sentence.
    if (isDigit(text[hit.start - 1]) && isDigit(hit.form[0])) continue;
    if (isDigit(text[hit.end]) && isDigit(hit.form[hit.form.length - 1])) continue;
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

function redactMessage(message: ChatMessage, forms: readonly PiiForm[]): ChatMessage {
  // ONE RULE, EVERY ROLE: no message is exempt. Only `content` (its text blocks) and `meta` are touched,
  // so a `reasoning` signature and `tool_calls` are left exactly as they came.
  const out: ChatMessage = { ...message };
  out.content = redactContent(message.content, forms);
  // A tool result's metadata reaches the model as a line of JSON (`providers/tool_meta.ts`), so its
  // strings are text like any other and its numbers are left as numbers.
  if (message.meta !== undefined) out.meta = redactDeep(message.meta, forms);
  return out;
}

/**
 * ONE MESSAGE AS IT ENTERS THE TRANSCRIPT - and therefore as the model is sent it. EVERY ROLE IS MASKED;
 * the message itself comes back unchanged when nothing is registered.
 *
 * `home` is the run's (a `Rollout`'s `home`, `../home.ts` `HomeArg`), so a test names the list it means
 * instead of moving the process-wide HOME - the same rule every other reader of home follows. A list
 * that cannot be read THROWS here, and the turn fails rather than storing or sending what this exists to
 * keep.
 */
export function piiMaskMessage(message: ChatMessage, home?: HomeArg): ChatMessage {
  const path = piiPath(home);
  const forms = path ? piiForms(piiRead(path)) : [];
  return forms.length ? redactMessage(message, forms) : message;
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
      if (field !== "name" && field !== "literal" && field !== "agent") {
        throw new Error(
          where + "." + field + ": unknown field — an entry holds name, literal and agent",
        );
      }
    }
    const name = typeof o.name === "string" ? piiName(o.name) : undefined;
    if (name === undefined) {
      throw new Error(
        where + ".name: " +
          (typeof o.name === "string" ? JSON.stringify(o.name) : describe(o.name)) +
          " is not a name — letters, digits and _ only, not starting with a digit: the name is also the" +
          " environment variable LOOM_PI_<name>",
      );
    }
    // Two names that read as one (`a-b` beside `a_b`) is the one old list that cannot be read by itself.
    if (
      name !== o.name &&
      (entries.some((e) => e.name === name) ||
        raw.some((v) => (v as { name?: unknown } | null)?.name === name))
    ) {
      throw new Error(
        where + ".name: " + JSON.stringify(o.name) + " must be renamed by hand — it reads as " +
          JSON.stringify(name) +
          ", which is taken: a name is letters, digits and _ only (the environment" +
          " variable LOOM_PI_<name>)",
      );
    }
    if (entries.some((e) => e.name === name)) {
      throw new Error(where + ".name: " + name + " is registered twice — one name, one value");
    }
    const literal = o.literal;
    if (typeof literal !== "string") throw new Error(where + ".literal must be a string");
    // NO LENGTH REFUSAL AT THE READ: a short value is a registered value that is not masked (`formsOf`).
    const agent = o.agent;
    if (agent !== undefined && typeof agent !== "boolean") {
      throw new Error(where + ".agent must be true or false");
    }
    entries.push({
      name,
      literal,
      ...(agent === true ? { agent: true } : {}),
    });
  });
  return entries;
}

function writeEntries(path: string, entries: readonly PiiEntry[]): void {
  const named = entries.map((entry) => ({
    name: entry.name,
    literal: entry.literal,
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
      " is not a name — use letters, digits and _ only, not starting with a digit (the name is also the" +
      " environment variable LOOM_PI_<name>). Nothing was written.",
  };
}

/** The refusal for a literal that is not a value: its canonical form (`canonicalOf`) is EMPTY, so
 * nothing is left once its separators (`- . ( )` and whitespace) are gone. A SHORT value is NOT
 * refused - it is stored and not masked (`formsOf`) - and neither writer draws a length line of its
 * own, so there is no second copy of the rule. */
function refuseLiteral(literal: string): PiiAdd | undefined {
  if (!canonicalOf(literal).length) {
    return {
      code: 2,
      out: [],
      err:
        "pii: there is no value there — nothing is left once its spaces, dashes, dots and parentheses are " +
        "gone. Nothing was written.",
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
function registeredLines(name: string, path: string, literal: string): string[] {
  const forms = formsOf({ name, literal });
  // NOTHING TO PRINT IS THE WHOLE OF THE RULE: no spelling of it reaches the floor, so there is no shape to
  // shape and the line names the fact instead - this value is stored and handable to code, and NOT masked.
  if (forms.length === 0) {
    return [
      "pii: " + name + " is registered in " + path +
      " (0600) and is NOT masked - it is shorter than " +
      floorOf(canonicalOf(literal)) +
      " characters once its spaces, dashes, dots and parentheses are gone, and masking it would eat the " +
      "numbers around it.",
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
    "     forms, every character but - . ( ) or a space shown as #:",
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
  agent = false,
): PiiAdd {
  if (!PII_NAME.test(name)) return refuseName(name);
  const refused = refuseLiteral(literal);
  if (refused) return refused;
  // THE STORED LITERAL IS WHAT THE PERSON TYPED, TRIMMED: every other spelling is an interpretation of it
  // (`variantsOf`), so the one thing kept is the original.
  const kept = literal.trim();
  const entries = piiRead(path);
  if (entries.some((e) => e.name === name)) return refuseDuplicate(name, path);
  writeEntries(path, [...entries, { name, literal: kept, ...(agent ? { agent: true } : {}) }]);
  return { code: 0, out: registeredLines(name, path, kept) };
}

/**
 * `editPii` — a registered value, CORRECTED IN PLACE: its name (a rename), its literal (a replacement), or both.
 *
 * WHY IT EXISTS. The sensitive block's rows carry `edit`, and the two things a person gets wrong about a value
 * are its NAME (`sin` when they meant `sin_bc`) and the digits themselves. Without this, fixing either one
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
  agent?: boolean,
): PiiAdd {
  if (!PII_NAME.test(to)) return refuseName(to);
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
    next = { name: to, literal: was.literal, ...(flag ? { agent: true } : {}) };
  } else {
    const refused = refuseLiteral(literal);
    if (refused) return refused;
    next = { name: to, literal: literal.trim(), ...(flag ? { agent: true } : {}) };
  }
  writeEntries(path, entries.map((entry, i) => (i === at ? next : entry)));
  return { code: 0, out: registeredLines(next.name, path, next.literal) };
}

/**
 * One form with every character but a separator replaced: the shape, and not the value.
 *
 * EXPORTED, because the private-info page shows the shapes and it may not compute them: a
 * second copy of "which characters are separators" is a second answer to what a value is, and the two would
 * drift the first time a shape is added here. The page renders what this returns and owns no rule at all.
 *
 * THIS IS THE ONE COPY OF THE SEPARATOR SET: `-`, `.`, `(`, `)` and whitespace are drawn as themselves,
 * and the floor is measured on the characters this shows as `#` (`canonicalOf` removes exactly them). */
export function shapeOf(form: string): string {
  return form.replace(/[^-.()\s]/g, "#");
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
  "       loom pii add <name> -            (the value comes from stdin)",
  "",
  "`-` READS THE VALUE FROM STDIN, so a key you paste never lands in your shell history (or in `ps` for",
  "the moment the command runs): `printf '%s' \"$MY_KEY\" | loom pii add OPENAI_API_KEY -`.",
  "",
  "Register a value that must never leave this machine: a government id, a card or bank number, a",
  "passport number. It goes into ~/.loom/pii.json (0600) trimmed, exactly as you typed it. What is",
  "replaced by [[masked <name>]] in what the model is sent - and stored so in the transcript - is EVERY",
  "SPELLING OF THE VALUE: the value as typed, the same with its spaces, dashes, dots and parentheses",
  "removed, and - when that leaves nothing but digits and the length is 9, 10, 15 or 16 - every grouping",
  "that length has (9 digits: 3-3-3 and 3-2-4), each joined with a dash and with a space. No other",
  "spelling is invented, so a dotted or parenthesised value is masked only if that is what was typed.",
  "",
  "A VALUE IS MASKED ONLY IF IT IS LONG ENOUGH: at least 8 characters once its separators are gone when",
  "it is a run of digits, and at least 6 otherwise - so a word-like value masks that word WHEREVER IT",
  "APPEARS, inside a longer word too, and in loom's own instructions and the files the agent reads.",
  "Under the floor it is STORED AND NOT MASKED: if code prints or returns it, it reaches the transcript",
  "and the model in the clear. Code reads it only by naming it (pii:[...], agent: true).",
  "",
  "The list is read per message, so a value added now is masked from the next one. The transcript holds",
  "[[masked <name>]] where the value was, and what is printed back is the SHAPE of each form, never its",
  "digits.",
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
    // `-` READS THE VALUE FROM STDIN: a key typed on a command line is kept in the shell's history file.
    const result = addPii(argv[1], argv[2] === "-" ? stdinValue() : argv[2], at);
    for (const line of result.out) console.log(line);
    if (result.err) console.error(result.err);
    return result.code;
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    return 2;
  }
}

/** THE WHOLE OF STDIN, minus the one trailing newline a pipe adds (`echo` and `printf '%s\\n'` both end
 * one). Read synchronously because this is a command: it prints its answer and exits. */
function stdinValue(): string {
  const buf = new Uint8Array(8192);
  const chunks: Uint8Array[] = [];
  for (;;) {
    let n: number | null = null;
    try {
      n = Deno.stdin.readSync(buf);
    } catch {
      n = null;
    }
    if (n === null) break;
    chunks.push(buf.slice(0, n));
  }
  const all = new Uint8Array(chunks.reduce((sum, c) => sum + c.length, 0));
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.length;
  }
  return new TextDecoder().decode(all).replace(/\r?\n$/, "");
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
 * Two refusals, and each is a decision rather than a defence:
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
/**
 * THE ENVIRONMENT VARIABLE A NAMED PII VALUE ARRIVES AS: `LOOM_PI_<name>`.
 *
 * THE PREFIX IS THE POINT: `LOOM_` is already what `mustScrub` drops from every process the agent chooses,
 * so a value delivered to an exec cannot leak to a child the agent starts, and the scrub needs no exception
 * for it. `PI` is for "private info"; the `pii` name itself is deferred to a rename.
 */
export const PII_ENV_PREFIX = "LOOM_PI_";

/** THE LIST VARIABLE: every name a person flagged `agent: true`, comma-separated, as a repl's exec sees it.
 *
 * IT HAS NO `_` AFTER `LOOM_PI` ON PURPOSE: a pii entry named `KEYS` is delivered as `LOOM_PI_KEYS`, and a
 * list called `LOOM_PI_KEYS` would be that very variable - the harness writes the list after the values, so
 * one entry named `KEYS` would overwrite the list with its own secret. `LOOM_PI` cannot collide with any
 * `LOOM_PI_<name>`. */
export const PII_KEYS_VAR = "LOOM_PI";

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
    // THE VALUE TRAVELS AS `LOOM_PI_<name>`, NOT AS THE BARE NAME: the prefix is what `mustScrub` already
    // drops from any process the agent starts (`LOOM_`), so the delivery needs no exception in the scrub.
    vars[PII_ENV_PREFIX + name] = entry.literal;
  }
  return { vars };
}

/**
 * THE NAMES THE AGENT MAY NAME: every entry whose `agent` flag is on, in file order.
 *
 * This is what a repl's environment carries as `LOOM_PI` (`PII_KEYS_VAR`) - the answer to "which values may
 * I ask for?" before the agent has asked for any. A name is not a secret (`piiRows` draws every one on the
 * private-info page); the literal never leaves this file except through `piiEnv`, and only after the same flag
 * said yes. A list that cannot be read is an EMPTY list here - a repl still starts, and `piiEnv` is where a
 * malformed file is loud.
 */
export function piiAgentNames(path: string): string[] {
  return readOrNone(path).filter((e) => e.agent === true).map((e) => e.name);
}

/** The list at `path`, `[]` when it cannot be read: nothing that boots a repl may fail on a broken list
 * (`piiEnv` is where a malformed file is loud). */
function readOrNone(path: string): PiiEntry[] {
  try {
    return piiRead(path);
  } catch {
    return [];
  }
}
