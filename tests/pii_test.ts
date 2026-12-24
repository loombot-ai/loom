// WHAT LEAVES THE MACHINE MASKED, unit for unit (`loom/pii.ts`, card t20261124-051901-6a51): the forms one
// literal becomes, the boundary that keeps a value INSIDE a longer number, idempotence, the two refusals
// `loom pii add` makes, and the attachment nothing touches. The DISPATCH POINT is its own file
// (`pii_dispatch_test.ts`): a real agent, and the message array its provider was actually handed.
import { assert, assertEquals, assertStringIncludes, assertThrows } from "@std/assert";
import { fromFileUrl, join } from "@std/path";
import {
  addPii,
  editPii,
  formsOf,
  piiAgentNames,
  type PiiEntry,
  piiEnv,
  piiForms,
  piiMaskMessage,
  piiRead,
  piiRows,
  redactText,
  shapeOf,
  variantsOf,
} from "../loom/pii.ts";
import { Repl } from "../loom/repl/repl.ts";
import { agentSaw, run, TEST_LIMITS } from "./rollout_fixtures.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";
import { childEnv } from "./spawned.ts";
import { withEnvWindow } from "./fixtures/env_window.ts";
import { NEVER } from "./fixtures/never.ts";

const HOME = await scratchDir("loom-pii-");
const entry = (name: string, literal: string): PiiEntry => ({ name, literal });
/** The phone every separator case is about. */
const phone = () => piiForms([entry("phone", "123-456-7890")]);
const exists = async (p: string) => {
  try {
    await Deno.stat(p);
    return true;
  } catch {
    return false;
  }
};

Deno.test("pii: the spellings a number is typed in - dash, space and flat - are replaced", () => {
  // THOSE THREE AND NOTHING ELSE: no dotted spelling and no parenthesised phone shape is
  // generated any more, so a value masks in a `.` or a `(` form only if that is what was typed or an `extra`.
  const out = redactText(
    "a 123-456-7890 b 123 456 7890 c 1234567890 d 123.456.7890 e (123) 456-7890 f",
    phone(),
  );
  assertEquals(
    out,
    "a [[masked phone]] b [[masked phone]] c [[masked phone]] d 123.456.7890 e (123) 456-7890 f",
  );
});

Deno.test("pii: a literal typed with no separators is grouped by its length", () => {
  // 10 -> 3-3-4, so typing a phone number flat produces the SAME three forms as typing it with dashes - in a
  // different ORDER, because THE VALUE AS TYPED is the first form (`formsOf`, review of #56).
  const flat = formsOf(entry("phone", "1234567890"));
  const dashed = formsOf(entry("phone", "123-456-7890"));
  assertEquals(flat[0], "1234567890", "the value as typed is the first form");
  assertEquals(dashed[0], "123-456-7890");
  assertEquals(
    [...flat].sort(),
    [...dashed].sort(),
    "the same three forms, either way it was typed",
  );
  // 9 -> BOTH groupings, 3-3-3 and 3-2-4, the typed value first.
  assertEquals(formsOf(entry("nine", "123456789")), [
    "123456789",
    "123-456-789",
    "123 456 789",
    "123-45-6789",
    "123 45 6789",
  ]);
  // ... and typed as a 3-3-3 or a 3-2-4 SIN, the same spellings come back with that one first.
  assertEquals(formsOf(entry("nine", "123-45-6789"))[0], "123-45-6789");
  assertEquals(
    [...formsOf(entry("nine", "123-45-6789"))].sort(),
    [...formsOf(entry("nine", "123456789"))].sort(),
    "the same five spellings, whichever of them was typed",
  );
  // 15 -> 4-6-5 and 16 -> 4-4-4-4: the two card widths, typed flat, so the grouped shape is the second form.
  assertEquals(formsOf(entry("amex", "123456789012345"))[1], "1234-567890-12345");
  assertEquals(formsOf(entry("visa", "1234567890123456"))[1], "1234-5678-9012-3456");
  // A literal that is not a bare run of digits is taken as typed: one group, one form. Its separators are
  // NOT removed and no grouping invents a second shape - an API key keeps exactly the form it was typed in.
  assertEquals(formsOf(entry("passport", "AB1234567")), ["AB1234567"]);
  assertEquals(
    formsOf(entry("key", "sk-ant-api03-abcdef")),
    ["sk-ant-api03-abcdef"],
    "a word-like value with dashes has only its typed form",
  );
  assertEquals(
    formsOf(entry("key", "my word-key")),
    ["my word-key"],
    "nor does a space or a dash make a second form of a word-like value",
  );
  assertEquals(
    piiRows([entry("key", "sk-ant-api03-abcdef")])[0].shapes,
    ["##-###-#####-######"],
    "the private-info page draws ONE shape line for a word-like value",
  );
  // A country-code phone IS a number: typed + flat, and 11 digits has no grouping in the table.
  assertEquals(
    formsOf(entry("phone", "+1 415 555 0100")),
    ["+1 415 555 0100", "+14155550100"],
    "a +-prefixed phone keeps its typed form and its flat form, and 11 digits is not grouped",
  );
});

Deno.test("pii: variantsOf is the whole machinery - typed, flat, grouped", () => {
  // ONE SMALL FUNCTION: the spellings the CODE makes for a value, before any length is
  // counted. There is no dotted spelling and no parenthesised phone shape in it, and NO `extra`: the
  // person's own spellings are added by `formsOf`, after the cap (see the extra cases below).
  assertEquals(variantsOf("123456789"), [
    "123456789",
    "123-456-789",
    "123 456 789",
    "123-45-6789",
    "123 45 6789",
  ], "9 has TWO groupings: 3-3-3 and 3-2-4, each joined with a dash and with a space");
  assertEquals(
    variantsOf("123-456-7890"),
    ["123-456-7890", "1234567890", "123 456 7890"],
    "as typed, the flat form, and 10 -> 3-3-4 - the typed dash form is not listed twice",
  );
  assertEquals(variantsOf("4111111111111111"), [
    "4111111111111111",
    "4111-1111-1111-1111",
    "4111 1111 1111 1111",
  ], "16 -> 4-4-4-4, a card");
  assertEquals(
    variantsOf("a!b@c#d$e%f^"),
    ["a!b@c#d$e%f^"],
    "no separator, no grouping, one spelling",
  );
  assertEquals(
    variantsOf("123.4567"),
    ["123.4567", "1234567"],
    "as typed, then its canonical form - a dot is a separator",
  );
  assertEquals(variantsOf("1234567"), ["1234567"], "7 has no grouping in the table");
  assertEquals(
    variantsOf("sk-ant-api03-abcdef"),
    ["sk-ant-api03-abcdef"],
    "a word-like value with dashes is ONE form: the canonical form and GROUPING are for numbers only",
  );
  assertEquals(
    variantsOf("my word-key"),
    ["my word-key"],
    "a word-like value with a space and a dash is ONE form too",
  );
  assertEquals(
    variantsOf("+1 415 555 0100"),
    ["+1 415 555 0100", "+14155550100"],
    "a country-code phone: typed, then its canonical form - 11 digits, no grouping",
  );
  assertEquals(
    variantsOf("+123456789"),
    ["+123456789", "123-456-789", "123 456 789", "123-45-6789", "123 45 6789"],
    "a +-prefixed 9-digit number takes its groupings from the digits",
  );
  assertEquals(
    variantsOf("+1234567890"),
    ["+1234567890", "123-456-7890", "123 456 7890"],
    "a +-prefixed 10-digit number takes its groupings from the digits",
  );
  assertEquals(
    variantsOf("+123456789012345"),
    ["+123456789012345", "1234-567890-12345", "1234 567890 12345"],
    "a +-prefixed 15-digit number takes its groupings from the digits",
  );
  assertEquals(
    variantsOf("+1234567890123456"),
    ["+1234567890123456", "1234-5678-9012-3456", "1234 5678 9012 3456"],
    "a +-prefixed 16-digit number takes its groupings from the digits",
  );
});

Deno.test("pii: a value is masked in BOTH Unicode normalisation forms (issue #69)", () => {
  // `redactText` finds a form with `indexOf` on the text's own code units, and one accented letter is ONE
  // code unit composed (NFC) and TWO decomposed (NFD): a value stored composed did not mask the same value
  // written decomposed, and the other way round. `spellingsOf` adds the other form; the TEXT IS NEVER
  // NORMALISED, so every byte that is not the value stays as it came.
  const composed = "pässwörd";
  const decomposed = composed.normalize("NFD");

  // STORED COMPOSED, THE TEXT DECOMPOSED - and the text around the match is left byte for byte as it came.
  assertEquals(
    redactText("tool said: " + decomposed + " (end)", piiForms([entry("pw", composed)])),
    "tool said: [[masked pw]] (end)",
    "a value stored NFC did not mask its NFD spelling",
  );
  // STORED DECOMPOSED, THE TEXT COMPOSED.
  assertEquals(
    redactText("tool said: " + composed + " (end)", piiForms([entry("pw", decomposed)])),
    "tool said: [[masked pw]] (end)",
    "a value stored NFD did not mask its NFC spelling",
  );
  // THE FORMS THEMSELVES: the typed spelling first, then the other normalisation form, each once.
  assertEquals(formsOf(entry("pw", composed)), [composed, decomposed]);
  assertEquals(formsOf(entry("pw", decomposed)), [decomposed, composed]);
  // THE REST OF THE TEXT IS NOT NORMALISED: another accented word in the same text, written decomposed,
  // comes back decomposed - the mask replaced the one run it matched and touched no other byte.
  const other = "naïve".normalize("NFD");
  assertEquals(
    redactText("a " + other + " b " + decomposed, piiForms([entry("pw", composed)])),
    "a " + other + " b [[masked pw]]",
    "the mask rewrote text it did not match",
  );

  // A PURE-ASCII VALUE GAINS NOTHING: NFC and NFD are the string that was typed, so it is still ONE form.
  assertEquals(
    formsOf(entry("key", "sk-ant-api03-abcdef")),
    ["sk-ant-api03-abcdef"],
    "an ASCII value has no other normalisation form",
  );
  assertEquals(
    formsOf(entry("key", "my word-key")),
    ["my word-key"],
    "nor does one with a space and a dash",
  );
  // A NUMBER IS UNCHANGED: digits and an optional `+` are ASCII, so there is nothing to add to the typed,
  // flat and grouped spellings.
  assertEquals(variantsOf("123-456-7890"), ["123-456-7890", "1234567890", "123 456 7890"]);
  assertEquals(
    variantsOf("123456789").length,
    5,
    "9 has its two groupings, joined two ways, and no more",
  );
  assertEquals(
    formsOf(entry("phone", "+1 415 555 0100")),
    ["+1 415 555 0100", "+14155550100"],
    "a +-prefixed number gains no spelling either",
  );
  // THE FLOOR IS MEASURED ON THE CANONICAL FORM, WHICH IS COMPOSED: the same value stored either way gets
  // the same decision, and the decomposed spelling's longer code-unit count does not lift it over the floor.
  assertEquals(formsOf(entry("pw", "Sécrét")), ["Sécrét", "Sécrét".normalize("NFD")]);
  assertEquals(
    formsOf(entry("pw", "Sécrét".normalize("NFD"))),
    ["Sécrét".normalize("NFD"), "Sécrét"],
    "stored decomposed, the same two forms",
  );
  assertEquals(formsOf(entry("pw", "pässw")), [], "five code points, under the floor");
  assertEquals(
    formsOf(entry("pw", "pässw".normalize("NFD"))),
    [],
    "the same five code points stored decomposed, and the same decision",
  );
});

Deno.test("pii: piiRows draws ONE shape line for an accented value, though it has two forms (issue #69)", () => {
  // THE PAGE'S OWN PROJECTION: the composed and the decomposed spelling are ONE value to a reader, and the
  // page draws the shape of each form - so the shapes are deduplicated, in order, and composed first.
  const accented = entry("pw", "Sécrét");
  assertEquals(
    formsOf(accented).length,
    2,
    "two forms: the composed spelling and the decomposed one",
  );
  assertEquals(
    piiRows([accented])[0].shapes,
    ["######"],
    "one shape line for the value, not one per normalisation form",
  );
  // THE ASCII FIXTURES ARE UNCHANGED: a word-like value draws the shape it drew before.
  assertEquals(piiRows([entry("key", "sk-ant-api03-abcdef")])[0].shapes, ["##-###-#####-######"]);
});

Deno.test("pii: a value CONTAINED in a longer number is not replaced", () => {
  // 8 digits, so no length grouping applies: one bare form, and the characters either side decide.
  const forms = piiForms([entry("sin", "12345678")]);
  assertEquals(redactText("id 1234567899", forms), "id 1234567899");
  assertEquals(redactText("id 9912345678", forms), "id 9912345678");
  // ... and on its own it goes, with the punctuation around it left alone.
  assertEquals(redactText("the sin 12345678.", forms), "the sin [[masked sin]].");
  assertEquals(redactText("sin=(12345678)", forms), "sin=([[masked sin]])");
});

Deno.test("pii: running the mask twice changes nothing", () => {
  const once = redactText("a 123-456-7890 b 123 456 7890 c 1234567890", phone());
  assertEquals(redactText(once, phone()), once);
  assertEquals(
    once,
    "a [[masked phone]] b [[masked phone]] c [[masked phone]]",
    "the placeholder itself must not be a form",
  );
});

Deno.test("pii: every message that enters the transcript is masked, whatever its role", () => {
  // THE MASK IS AT THE ENTRY (`piiMaskMessage`, `worker/agent.ts` `#push`): what is stored is what is sent.
  const dir = join(HOME, "roles");
  Deno.mkdirSync(join(dir, ".loom"), { recursive: true });
  Deno.writeTextFileSync(
    join(dir, ".loom", "pii.json"),
    JSON.stringify([{ name: "phone", literal: "123-456-7890" }]) + "\n",
  );
  const mask = (m: Parameters<typeof piiMaskMessage>[0]) => piiMaskMessage(m, dir);

  assertEquals(
    mask({ role: "system", content: "never repeat 123-456-7890" }).content,
    "never repeat [[masked phone]]",
    "the system message is masked",
  );
  assertEquals(
    mask({ role: "user", content: "the number is 123-456-7890" }).content,
    "the number is [[masked phone]]",
    "a user message is masked",
  );

  // AN ASSISTANT MESSAGE IS MASKED LIKE ANY OTHER - ONE rule, no role check. Its `content` is text, and
  // its `reasoning` (a signature is ciphertext) and its `tool_calls` are fields `redactMessage` does not
  // touch at all, so those go back exactly as they came.
  const assistant = {
    role: "assistant",
    content: "the number is 123-456-7890",
    reasoning: { text: "the value is 123-456-7890", signature: "c2ln1234567890bmF0dXJl" },
    tool_calls: [{
      id: "c1",
      type: "function",
      function: { name: "repl_run", arguments: '{"code":"cat /tmp/123-456-7890.txt"}' },
    }],
  };
  const maskedAssistant = mask(assistant);
  assertEquals(
    maskedAssistant.content,
    "the number is [[masked phone]]",
    "an assistant message's own text is masked too",
  );
  assertEquals(
    maskedAssistant.reasoning,
    assistant.reasoning,
    "its reasoning is not a field the mask touches - a signature is ciphertext",
  );
  assertEquals(
    maskedAssistant.tool_calls,
    assistant.tool_calls,
    "nor are its tool calls",
  );

  // A TOOL MESSAGE: its text blocks and its `meta` are masked, and an attachment block is not touched.
  const tool = {
    role: "tool",
    name: "repl_run",
    tool_call_id: "c1",
    content: [
      { type: "text", text: "read 123-456-7890" },
      { type: "image", media_type: "image/png", data: "AAAABBBB", path: "/tmp/123-456-7890.png" },
    ],
    meta: { path: "/tmp/123-456-7890.txt", elapsed_ms: 3 },
  };
  const masked = mask(tool);
  assertEquals(masked.content[0].text, "read [[masked phone]]", "a tool result is masked");
  assertEquals(
    masked.content[1],
    tool.content[1],
    "an attachment is out of scope: its path and its bytes are exactly what they were",
  );
  assertEquals(masked.meta.path, "/tmp/[[masked phone]].txt", "a tool's meta is masked");
  assertEquals(masked.meta.elapsed_ms, 3);

  // NO LIST AT ALL: the message is handed back exactly as it came.
  const none = { role: "user", content: "a 123-456-7890" };
  assertEquals(piiMaskMessage(none, join(HOME, "no-home")), none);
});

Deno.test("pii add: a value shorter than 8 characters is STORED and NOT MASKED, and it is not printed", () => {
  // OWNER, 2026-12-20: a short password is worth storing for code to use (`pii:[...]`), and a value this short
  // must not be masked - it would eat the digits of phone numbers, order ids and timestamps. So the write
  // SUCCEEDS and the entry takes part in no replacement at all.
  const path = join(HOME, "short", ".loom", "pii.json");
  const r = addPii("pw", "1234", path);
  assertEquals(r.code, 0);
  assertEquals(piiRead(path), [entry("pw", "1234")]);
  assertStringIncludes(r.out.join("\n"), "NOT masked");
  assert(!r.out.join("").includes("1234"), "the output carries no digit of the value");
  // NO FORMS, so no page would draw a shape and no transcript would replace it - and the value's own digits
  // sitting in an order id or a timestamp stay as they are.
  const read = piiRead(path);
  assertEquals(formsOf(read[0]), []);
  assertEquals(piiRows(read)[0].shapes, []);
  assertEquals(
    redactText("order 1234 shipped, card 9999", piiForms(read)),
    "order 1234 shipped, card 9999",
    "so the value's own digits inside an order id stay as they are",
  );
});

Deno.test("pii: the floor is 8 for a run of digits and 6 for anything else", () => {
  // ONE CHECK, ON THE CANONICAL FORM (`formsOf`): every spelling of a value has the same canonical length,
  // so there is no per-variant check. ITS ONE PURPOSE: a short number must not be masked
  // inside the phone numbers, order ids and timestamps that have nothing to do with it.
  const punctuation = entry("pw", "a!b@c#d$e%f^");
  assertEquals(
    formsOf(punctuation),
    ["a!b@c#d$e%f^"],
    "none of its characters is a separator, so its canonical form is itself",
  );
  assertEquals(
    redactText("the pw is a!b@c#d$e%f^ here", piiForms([punctuation])),
    "the pw is [[masked pw]] here",
  );

  // A RUN OF DIGITS: EIGHT. Seven is under the floor in every spelling - the dotted and parenthesised ones
  // included, because the canonical form is what is counted.
  assertEquals(formsOf(entry("pw", "1234567")), [], "seven digits, masked nowhere");
  assertEquals(formsOf(entry("pw", "123-4567")), [], "seven counted: a dash is not a character");
  assertEquals(formsOf(entry("pw", "123.4567")), [], "nor is a dot");
  assertEquals(formsOf(entry("pw", "12345678")), ["12345678"], "eight digits is masked");
  assertEquals(
    redactText(
      "call 123-4567 or 123.4567 now",
      piiForms([entry("a", "123-4567"), entry("b", "123.4567")]),
    ),
    "call 123-4567 or 123.4567 now",
    "nothing of a short number is masked, in any of its spellings",
  );

  // THE COUNT IS IN CODE POINTS, not UTF-16 units: four astral letters are FOUR characters, so a value of
  // four of them is under the floor - `.length` would say eight and mask it.
  const astral = "𐐷𐐷𐐷𐐷";
  assertEquals(astral.length, 8, "four characters, eight UTF-16 units");
  assertEquals([...astral].length, 4);
  assertEquals(formsOf(entry("pw", astral)), [], "four code points is under the floor of 6");
  assertEquals(formsOf(entry("pw", astral + "𐐷𐐷")), [astral + "𐐷𐐷"], "six code points is masked");

  // ANYTHING ELSE: SIX - and a word-like value masks that word wherever it appears. Over-masking, not a
  // leak, and the page says so.
  const word = entry("pw", "config");
  assertEquals(formsOf(word), ["config"]);
  assertEquals(redactText("the config file", piiForms([word])), "the [[masked pw]] file");
  assertEquals(formsOf(entry("pw", "confi")), [], "five characters is under the floor");
  assertEquals(formsOf(entry("pw", "confi9")), ["confi9"], "six characters, and not all digits");
  assertEquals(
    formsOf(entry("pw", "pässwör")),
    ["pässwör", "pässwör".normalize("NFD")],
    "seven letters, masked - as typed, then in the other normalisation form (issue #69)",
  );
  assertEquals(formsOf(entry("pw", "pässw")), [], "five letters, not");

  // THE SHAPE IS WHERE THE SEPARATOR SET LIVES, and the canonical form removes exactly what a shape draws
  // as itself: `a!b@c#d$e%f^` has none in it, where `(123) 456-7890` has four.
  assertEquals(shapeOf("(123) 456-7890"), "(###) ###-####");
  assertEquals(shapeOf("a!b@c#d$e%f^"), "############");

  // A PHONE: as typed, its canonical form, and the groupings of its length - each joined with '-' and ' '.
  assertEquals(
    formsOf(entry("phone", "123-456-7890")),
    ["123-456-7890", "1234567890", "123 456 7890"],
  );
  assertEquals(
    formsOf(entry("phone", "(123) 456-7890")).length,
    4,
    "typed with parentheses: the canonical form and its groupings come back",
  );
});

Deno.test("pii: the value AS TYPED is a form - a `!` or a `_` is masked in the spelling it was typed in", () => {
  // THE HIGH BUG (found in review of #56, and it was on main too): `formsOf` generated only the JOINS, which
  // are the letters and digits joined - so a value typed with a character those joins cannot reproduce was
  // masked in four spellings it had never been typed in and NOT in the one it was, and the typed literal
  // reached the transcript in the clear.
  const bang = entry("pw", "Ab1!Ab1!Ab1!");
  // ONE SPELLING: the `!` is part of the value, so the flat form is the same string and no grouping applies
  // (the separator is whitespace and `-` only, and a grouping is for a run of digits).
  assertEquals(formsOf(bang), ["Ab1!Ab1!Ab1!"]);
  assertEquals(
    redactText("the password is Ab1!Ab1!Ab1! ok", piiForms([bang])),
    "the password is [[masked pw]] ok",
  );
  const under = entry("pw", "abcd_efgh_12");
  assertEquals(formsOf(under), ["abcd_efgh_12"], "the `_` is part of the value, and it counts 12");
  // AND THE TYPED SPELLING IS A FORM OF ITS OWN WHERE THE GENERATED ONES CANNOT MAKE IT: the flat form and
  // the groupings are uniform, so a value typed with TWO KINDS of separator is the case they cannot
  // reproduce. This is what makes the typed value's own entry in `variantsOf` load-bearing.
  const mixed = entry("pw", "123 456-7890");
  assertEquals(formsOf(mixed)[0], "123 456-7890", "the value exactly as typed, and first");
  assertEquals(
    formsOf(mixed),
    ["123 456-7890", "1234567890", "123-456-7890", "123 456 7890"],
    "typed, flat, and the two grouped spellings",
  );
  assertEquals(
    redactText("card 123 456-7890 end", piiForms([mixed])),
    "card [[masked pw]] end",
    "a spelling the generated ones cannot reproduce is still masked",
  );
  assertEquals(
    redactText("key abcd_efgh_12 end", piiForms([under])),
    "key [[masked pw]] end",
  );
  // MUTATION CHECK: delete the typed value from `variantsOf` and the two arrays above lose their first
  // element and both redactions leave the value in place - so these tests are about that line and not about
  // the generated spellings.
  //
  // A VALUE THE GENERATED SPELLINGS *CAN* REPRODUCE IS NOT LISTED TWICE: a bare run of digits is its own
  // typed form, so a value of 8+ digits carries ONE form and no duplicate of the one it was typed as.
  assertEquals(formsOf(entry("sin", "12345678")), ["12345678"], "one form, listed once");
  assertEquals(
    formsOf(entry("phone", "123-456-7890")).filter((f) => f === "123-456-7890"),
    ["123-456-7890"],
    "the typed form is not listed twice",
  );
});

Deno.test("pii: a digit beside a form is containment only where the FORM'S OWN EDGE is a digit", () => {
  // THE CONTAINMENT RULE IS ABOUT A NUMBER INSIDE A LONGER NUMBER (`12345678` in `1234567899`), and it used
  // to fire on ANY form with a digit beside it. Now that the value AS TYPED is a form, `9Ab1!Ab1!Ab1!0`
  // was left in the clear over digits that have nothing to do with the value (review of #56, 2026-12-20):
  // the form's own edge has to be the digit for the rule to say anything.
  const pw = piiForms([entry("pw", "Ab1!Ab1!Ab1!")]);
  assertEquals(
    redactText("9Ab1!Ab1!Ab1!0", pw),
    "9[[masked pw]]0",
    "a letter edge is not a number",
  );
  assertEquals(
    redactText("the pw is Ab1!Ab1!Ab1! ok", pw),
    "the pw is [[masked pw]] ok",
  );
  // AND A VALUE WHOSE OWN EDGE IS A DIGIT IS STILL CONTAINED: the longer number keeps every digit.
  const sin = piiForms([entry("sin", "12345678")]);
  assertEquals(redactText("id 1234567899", sin), "id 1234567899");
  assertEquals(redactText("id 9912345678", sin), "id 9912345678");
});
Deno.test("pii add: nothing left once its separators are gone is refused, and it writes nothing", async () => {
  // THE ONE LITERAL REFUSAL THERE IS NOW: a SHORT value is stored and not masked, so what
  // is left of the length rule is only that there has to be a value at all - and that is a literal of
  // nothing but the separators a shape draws as themselves (`- . ( )` and space).
  const path = join(HOME, "blank", ".loom", "pii.json");
  const r = addPii("blank", "---", path);
  assertEquals(r.code, 2);
  assertStringIncludes(r.err ?? "", "there is no value there");
  assert(!(r.err ?? "").includes("---"), "a refusal must not echo the value into a transcript");
  assertEquals(await exists(path), false, "a refusal writes nothing");
  // PUNCTUATION IS A VALUE NOW, and only a SHORT one: three `!` characters is three characters, so it is
  // stored, said to be NOT masked, and replaced nowhere.
  const bang = addPii("bang", "!!!", path);
  assertEquals(bang.code, 0, "punctuation is a value: " + (bang.err ?? ""));
  assertStringIncludes(bang.out.join("\n"), "NOT masked");
  assertEquals(formsOf(piiRead(path)[0]), [], "three characters is under the floor");
});

Deno.test("pii add: a duplicate name is refused, and the first value stands", () => {
  const path = join(HOME, "dup", ".loom", "pii.json");
  assertEquals(addPii("sin", "1234567890", path).code, 0);
  const again = addPii("sin", "9876543210", path);
  assertEquals(again.code, 2);
  assertStringIncludes(again.err ?? "", "sin");
  assert(!(again.err ?? "").includes("9876543210"), "and it must not print the value being added");
  assertEquals(piiRead(path).map((e) => e.literal), ["1234567890"]);
});

Deno.test("pii add: the file is 0600 and what it PRINTS is the shape, never the digits", async () => {
  const path = join(HOME, "added", ".loom", "pii.json");
  const r = addPii("phone", "123-456-7890", path);
  assertEquals(r.code, 0);
  assertEquals((await Deno.stat(path)).mode! & 0o777, 0o600);
  assertEquals(piiRead(path), [entry("phone", "123-456-7890")]);
  // Nothing but the path and the file MODE - neither of which is the value - carries a digit at all.
  const shown = r.out.join("\n").split(path).join("").split("(0600)").join("");
  assert(!/[0-9]/.test(shown), "printed: " + shown);
  assertStringIncludes(shown, "###-###-####");
  assertStringIncludes(shown, "[[masked phone]]");
});

Deno.test("pii edit: a RENAME keeps the value, and the new name is what masks it", () => {
  const path = join(HOME, "rename", ".loom", "pii.json");
  assertEquals(addPii("sin", "123456789", path).code, 0);
  // AN EMPTY LITERAL IS THE PAGE'S OWN CASE: a saved value is never drawn again, so the editor's value box is
  // empty and empty has to mean 'leave it'. "" and undefined are the same answer.
  const r = editPii("sin", "sin_bc", "", path);
  assertEquals(r.code, 0);
  assertEquals(
    piiRead(path),
    [entry("sin_bc", "123456789")],
    "the value travels, the name does not",
  );
  const forms = piiForms(piiRead(path));
  assertEquals(redactText("id 123-456-789", forms), "id [[masked sin_bc]]");
  // AND WHAT A RENAME MUST NOT DO: leave the old marker standing.
  assert(!r.out.join("\n").includes("[[masked sin]]"), "printed: " + r.out.join("\n"));
  assertStringIncludes(r.out.join("\n"), "[[masked sin_bc]]");
});

Deno.test("pii edit: a FILLED literal replaces the value, and the old one stops masking", () => {
  const path = join(HOME, "replace", ".loom", "pii.json");
  assertEquals(addPii("phone", "123-456-7890", path).code, 0);
  assertEquals(editPii("phone", "phone", "987-654-3210", path).code, 0);
  assertEquals(piiRead(path), [entry("phone", "987-654-3210")]);
  const forms = piiForms(piiRead(path));
  assertEquals(
    redactText("a 123-456-7890 b 987-654-3210", forms),
    "a 123-456-7890 b [[masked phone]]",
  );
  // ONE NAME, ONE VALUE still holds: the replacement does not add a second entry.
  assertEquals(piiRead(path).length, 1);
});

Deno.test("pii edit: the refusals are addPii's, and none of them writes", () => {
  const path = join(HOME, "bad-edit", ".loom", "pii.json");
  assertEquals(addPii("sin", "123456789", path).code, 0);
  assertEquals(addPii("card", "4111111111111111", path).code, 0);
  // A RENAME ONTO A NAME ANOTHER ENTRY HAS: two values for one marker is the ambiguity this refuses.
  const dup = editPii("sin", "card", "", path);
  assertEquals(dup.code, 2);
  assertStringIncludes(dup.err ?? "", "already registered");
  assert(!(dup.err ?? "").includes("4111"), "and a refusal never prints a value");
  // A NAME THAT IS NOT A NAME.
  assertEquals(editPii("sin", "sin bc", "", path).code, 2);
  // NOTHING REGISTERED UNDER THE OLD NAME: a second press on the same edit is a refusal, not an empty success.
  const gone = editPii("nothing", "anything", "", path);
  assertEquals(gone.code, 2);
  assertStringIncludes(gone.err ?? "", "nothing");
  // NOTHING LEFT ONCE THE SEPARATORS ARE GONE - THE ONE LITERAL REFUSAL THERE IS NOW: a
  // SHORT value is refused by neither writer any more, it is stored and not masked (`formsOf`).
  const blank = editPii("sin", "sin", "---", path);
  assertEquals(blank.code, 2);
  assertStringIncludes(blank.err ?? "", "there is no value there");
  // AND THE SAME NAME FOR THE SAME NAME IS NOT A DUPLICATE: it is an entry edited in place.
  assertEquals(piiRead(path), [entry("sin", "123456789"), entry("card", "4111111111111111")]);
});

Deno.test("pii edit: a SHORT value replaces the value, and is NOT masked", () => {
  // OWNER, 2026-12-20: a value with no spelling long enough is stored so code can be handed it, and it takes
  // part in no replacement - so an edit to one has to be as accepted as an add of one, and as quiet about it.
  const path = join(HOME, "short-edit", ".loom", "pii.json");
  assertEquals(addPii("sin", "123456789", path).code, 0);
  const r = editPii("sin", "sin", "1234", path);
  assertEquals(r.code, 0);
  assertEquals(piiRead(path), [entry("sin", "1234")], "the value was replaced, not kept");
  assertStringIncludes(r.out.join("\n"), "NOT masked");
  assert(!r.out.join("").includes("1234"), "the output carries no digit of the value");
  assertEquals(piiForms(piiRead(path)), [], "a short value takes part in no replacement");
});

Deno.test("pii: a list that still carries `extra` is refused, loudly", () => {
  // `extra` IS DELETED, and `piiRead` refuses a field it does not know: an entry holds name, literal and
  // agent. A loud refusal beats silently reading a list this code does not understand, and nothing is
  // masked-or-sent in the meantime.
  const path = join(HOME, "extra-refused", ".loom", "pii.json");
  Deno.mkdirSync(join(HOME, "extra-refused", ".loom"), { recursive: true });
  Deno.writeTextFileSync(
    path,
    JSON.stringify([{ name: "sin", literal: "123456789", extra: ["123/456/789"] }]) + "\n",
  );
  assertThrows(() => piiRead(path), Error, "extra");
  // AND THE MESSAGE NAMES THE FIELDS AN ENTRY MAY HOLD.
  try {
    piiRead(path);
    assert(false, "an entry with `extra` was read");
  } catch (e) {
    assertStringIncludes(String((e as Error).message), "name, literal and agent");
  }
});
Deno.test("pii: a refused name says WHICH name, not its type", () => {
  // THE MESSAGE SAID `entry 1.name: string is not a name` - the TYPE of the thing that was wrong, not the
  // thing. In a file a person wrote by hand, with one bad entry among good ones, that named nothing. It
  // quotes the entry's own name now, and a name that is not a string says what it is instead.
  const path = join(HOME, "bad-name-named", ".loom", "pii.json");
  Deno.mkdirSync(join(HOME, "bad-name-named", ".loom"), { recursive: true });
  Deno.writeTextFileSync(
    path,
    JSON.stringify([{ name: "sin", literal: "123456789" }, {
      name: "my id",
      literal: "987654321",
    }]) +
      "\n",
  );
  assertThrows(() => piiRead(path), Error, 'entry 2.name: "my id" is not a name');
  assertThrows(() => piiRead(path), Error, "letters, digits and _ only");
  Deno.writeTextFileSync(path, JSON.stringify([{ name: 7, literal: "123456789" }]) + "\n");
  assertThrows(() => piiRead(path), Error, "entry 1.name must be a string, not number");
});
Deno.test("pii: a short value edited into the FILE by hand is read, and it is not masked", async () => {
  // THE READER TAKES IT TOO: the length is a masking rule now, not a validity rule, and a file a person wrote
  // by hand is not refused for holding a short value.
  const path = join(HOME, "handmade", ".loom", "pii.json");
  await Deno.mkdir(join(HOME, "handmade", ".loom"), { recursive: true });
  await Deno.writeTextFile(path, JSON.stringify([{ name: "pw", literal: "1234567" }]));
  assertEquals(piiRead(path), [entry("pw", "1234567")]);
  assertEquals(piiForms(piiRead(path)), [], "and it takes part in no replacement");
});

Deno.test("pii: the verb is reachable as \`loom pii add\`, and its output carries no digit", async () => {
  const root = fromFileUrl(import.meta.resolve("../"));
  const home = await scratchDir("loom-pii-cli-");
  const run = async (args: string[]) => {
    const { code, stdout, stderr } = await new Deno.Command(Deno.execPath(), {
      args: ["run", "-A", root + "loom/main.ts", ...args],
      stdin: "null",
      stdout: "piped",
      stderr: "piped",
      env: childEnv({ HOME: home }),
    }).output();
    return { code, out: new TextDecoder().decode(stdout), err: new TextDecoder().decode(stderr) };
  };
  const added = await run(["pii", "add", "sin", "123-456-7890"]);
  assertEquals(added.code, 0, added.err);
  const path = join(home, ".loom", "pii.json");
  assertStringIncludes(await Deno.readTextFile(path), "123-456-7890");
  assertEquals((await Deno.stat(path)).mode! & 0o777, 0o600);
  const shown = added.out.split(path).join("").split("(0600)").join("");
  assert(!/[0-9]/.test(shown), "the verb printed a digit: " + shown);
  // A second add of the same name is refused by the same CLI, and writes nothing.
  const again = await run(["pii", "add", "sin", "9876543210"]);
  assertEquals(again.code, 2);
  assertStringIncludes(again.err, "already");
  assert(!again.err.includes("9876543210"), "and a refusal does not echo the value");
  // `loom pii` ALONE is this verb's own help, never a task named "pii".
  const help = await run(["pii"]);
  assertEquals(help.code, 0);
  assertStringIncludes(help.out, "loom pii add <name> <literal>");
});

Deno.test("pii: `loom pii add NAME -` takes the value from STDIN, trimming one newline", async () => {
  // A KEY ON A COMMAND LINE IS A KEY IN THE SHELL'S HISTORY FILE (and in `ps` while the command runs), so
  // `-` reads the whole of stdin instead. What is stored is the literal trimmed, exactly as typed.
  const root = fromFileUrl(import.meta.resolve("../"));
  const home = await scratchDir("loom-pii-stdin-");
  const secret = "sk-stdin-1234567890abcdef";
  const cmd = new Deno.Command(Deno.execPath(), {
    args: ["run", "-A", root + "loom/main.ts", "pii", "add", "OPENAI_API_KEY", "-"],
    stdin: "piped",
    stdout: "piped",
    stderr: "piped",
    env: childEnv({ HOME: home }),
  }).spawn();
  const w = cmd.stdin.getWriter();
  await w.write(new TextEncoder().encode(secret + "\n"));
  await w.close();
  const { code, stdout, stderr } = await cmd.output();
  const out = new TextDecoder().decode(stdout);
  const err = new TextDecoder().decode(stderr);
  assertEquals(code, 0, err);
  const path = join(home, ".loom", "pii.json");
  assertEquals(JSON.parse(await Deno.readTextFile(path)), [
    { name: "OPENAI_API_KEY", literal: secret },
  ]);
  assert(!out.includes(secret) && !err.includes(secret), "the verb printed the value");
  // THE VALUE NEVER APPEARS IN THE COMMAND LINE: the argv this test built holds `-`, which is the point.
  assertStringIncludes(out, "OPENAI_API_KEY");
});

// ── THE `agent` FLAG, AND THE ENVIRONMENT A REPL IS GIVEN FROM IT ────────────────────────────────────────────

Deno.test("pii: the agent flag is stored, listed, and survives an edit that leaves it alone", async () => {
  const dir = await scratchDir("loom-pii-flag-");
  const path = join(dir, "pii.json");
  assertEquals(addPii("cf", "abcdefgh12345678", path, true).code, 0);
  assertEquals(addPii("nid", "123-456-7890", path).code, 0);
  const entries = piiRead(path);
  assertEquals(entries.find((e) => e.name === "cf")?.agent, true);
  assertEquals(entries.find((e) => e.name === "nid")?.agent, undefined);
  assertEquals(piiRows(entries).map((r) => [r.name, r.agent]), [["cf", true], ["nid", false]]);
  // A rename with no `agent` argument keeps the flag: an edit is not an un-flag.
  assertEquals(editPii("cf", "cf2", "", path).code, 0);
  assertEquals(piiRead(path).find((e) => e.name === "cf2")?.agent, true);
  // And `false` clears it.
  assertEquals(editPii("cf2", "cf2", "", path, false).code, 0);
  assertEquals(piiRead(path).find((e) => e.name === "cf2")?.agent, undefined);
});

Deno.test("pii: a value reaches a repl's environment only when its agent flag is on", async () => {
  const dir = await scratchDir("loom-pii-env-");
  const path = join(dir, "pii.json");
  assertEquals(addPii("CF_token", "abcdefgh12345678", path, true).code, 0);
  assertEquals(addPii("sin", "123-456-7890", path).code, 0);
  // THE NAME IS AN ENVIRONMENT VARIABLE NAME (`LOOM_PI_<name>`), so a dashed one is refused AT THE WRITE
  // and there is no second rule at the delivery to trip over.
  const dashed = addPii("Some-ID", "123456789012", path, true);
  assertEquals(dashed.code, 2);
  assertStringIncludes(String(dashed.err), "is not a name");
  assertEquals(addPii("Some_ID", "123456789012", path, true).code, 0);

  const ok = piiEnv(["CF_token"], path);
  assertEquals(ok.refused, undefined);
  // THE VALUE TRAVELS AS LOOM_PI_<name>, NOT AS THE BARE NAME: LOOM_ is what the scrub already drops, so
  // a delivered value cannot leak to a child the agent starts.
  assertEquals(ok.vars, { LOOM_PI_CF_token: "abcdefgh12345678" });

  // NOT FLAGGED: the person who stored it did not say the agent may use it.
  assertStringIncludes(String(piiEnv(["sin"], path).refused), "not marked as usable by the agent");
  assertEquals(piiEnv(["sin"], path).vars, {});
  // UNKNOWN: a typo is not an empty variable.
  assertStringIncludes(String(piiEnv(["missing"], path).refused), "no value registered");
  // THE LIST THE AGENT READS BEFORE ASKING: only the flagged ones, never the value.
  assertEquals(piiAgentNames(path), ["CF_token", "Some_ID"]);
  // A VALUE REGISTERED UNDER AN OS VARIABLE'S NAME arrives as `LOOM_PI_PATH` and never as `PATH`: the
  // prefix is the whole of the collision story - no delivered name can collide with a booted one.
  assertEquals(addPii("PATH", "abcdefgh12345678", path, true).code, 0);
  assertEquals(piiEnv(["PATH"], path).vars, { LOOM_PI_PATH: "abcdefgh12345678" });
});

Deno.test("pii: an exec's environment reaches the body and `sh`, past mustScrub", async () => {
  const dir = await scratchDir("loom-pii-repl-env-");
  const repl = new Repl({
    name: "pii-env",
    workdir: dir,
    logDir: dir,
    bridgeUrl: "http://127.0.0.1:1",
    token: "t",
    workerId: "w-1",
    attachmentLimits: TEST_LIMITS,
    onOutput: () => {},
    onPromotedMs: () => {},
  });
  try {
    // A KEY-shaped name on purpose: `mustScrub` strips every `_API_KEY` at spawn, and the value a person
    // named arrives with the EXEC instead (`js_repl.ts` `case "exec"`), which is the one door through it -
    // and it arrives as `LOOM_PI_<name>`, so `$LOOM_PI_ANTHROPIC_API_KEY` is what both the body and `sh`
    // read.
    const ran = await repl.run(
      'const sh1 = await sh("echo $LOOM_PI_ANTHROPIC_API_KEY"); ' +
        'return JSON.stringify([Deno.env.get("LOOM_PI_ANTHROPIC_API_KEY"), sh1.stdout.trim(), ' +
        'Deno.env.get("LOOM_PI")]);',
      "e1",
      {
        waitMs: 250,
        maxWaitMs: 30_000,
        wake: NEVER,
        env: {
          LOOM_PI_ANTHROPIC_API_KEY: "sk-abcdefgh12345678",
          LOOM_PI: "ANTHROPIC_API_KEY",
        },
      },
    );
    // THE THREE HALVES SEPARATELY: the body's own env, the shell's env, and the list - a single substring
    // over the whole JSON would pass on the body alone with `sh` broken.
    const said = (v: unknown) =>
      (v as Array<{ text?: string }> | undefined)?.map((b) => b.text ?? "").join("") ?? "";
    const [body, shOut, list] = JSON.parse(said(ran.value)) as [unknown, unknown, unknown];
    assertEquals(body, "sk-abcdefgh12345678", "Deno.env.get in the body");
    assertEquals(shOut, "sk-abcdefgh12345678", "the same name from sh's own environment");
    assertEquals(list, "ANTHROPIC_API_KEY", "LOOM_PI names what the agent may ask for");
  } finally {
    await repl.close();
  }
});

Deno.test("pii: a repl child does NOT inherit the harness's LOOM_PI - the exec's own arrives", async () => {
  // THE HARNESS'S LIST IS NOT THIS REPL'S LIST, and the rule that keeps it out is just `LOOM_`
  // (`proc.ts` `inheritableEnv` -> `mustScrub`): the child's environment is scrubbed at spawn, so the
  // session's own `LOOM_PI` never reaches it.
  await withEnvWindow(["LOOM_PI"], async () => {
    Deno.env.set("LOOM_PI", "SOMEONE_ELSES_LIST");
    const dir = await scratchDir("loom-pii-inherit-");
    const repl = new Repl({
      name: "inherit",
      workdir: dir,
      logDir: dir,
      bridgeUrl: "http://127.0.0.1:1",
      token: "t",
      workerId: "w-1",
      attachmentLimits: TEST_LIMITS,
      onOutput: () => {},
      onPromotedMs: () => {},
    });
    const said = (v: unknown) =>
      (v as Array<{ text?: string }> | undefined)?.map((b) => b.text ?? "").join("") ?? "";
    const read = 'return JSON.stringify([Deno.env.get("LOOM_PI") ?? null])';
    try {
      // THE EXEC'S OWN LIST REACHES THE BODY.
      const named = await repl.run(read, "e1", {
        waitMs: 250,
        maxWaitMs: 30_000,
        wake: NEVER,
        env: { LOOM_PI: "CF_token" },
      });
      assertEquals(
        JSON.parse(said(named.value)),
        ["CF_token"],
        "the exec's LOOM_PI did not arrive: " + String(named.error ?? ""),
      );
      // AND NOTHING OF THE HARNESS'S LIST IS IN THE CHILD: an exec that names no environment reads none.
      const bare = await repl.run(read, "e2", {
        waitMs: 250,
        maxWaitMs: 30_000,
        wake: NEVER,
      });
      assertEquals(
        JSON.parse(said(bare.value)),
        [null],
        "the child inherited the harness's LOOM_PI",
      );
    } finally {
      await repl.close();
    }
  });
});
Deno.test("pii: an exec's environment is an OVERLAY - no name is refused, and nothing outlives the exec", async () => {
  // Every name a pii delivery carries is `LOOM_PI_*` and the child's own boot environment has no `LOOM_`
  // variable at all (scrubbed at spawn), so nothing delivered shadows anything booted; and the overlay
  // (`js_repl.ts` `execScope`) reads first, so even a name the child DID boot with is simply overlaid for
  // that exec and gone the next.
  const dir = await scratchDir("loom-pii-overlay-");
  const repl = new Repl({
    name: "overlay",
    workdir: dir,
    logDir: dir,
    bridgeUrl: "http://127.0.0.1:1",
    token: "t",
    workerId: "w-1",
    attachmentLimits: TEST_LIMITS,
    onOutput: () => {},
    onPromotedMs: () => {},
  });
  try {
    const read = 'return JSON.stringify([Deno.env.get("PATH")])';
    const ran = await repl.run(read, "e1", {
      waitMs: 250,
      maxWaitMs: 30_000,
      wake: NEVER,
      env: { PATH: "/nowhere" },
    });
    assert(!ran.error, "an exec env was refused: " + String(ran.error ?? ""));
    assertEquals(
      JSON.parse((ran.value as Array<{ text?: string }>).map((b) => b.text ?? "").join("")),
      ["/nowhere"],
      "the exec's own value did not shadow the booted one",
    );
    // AND THE NEXT EXEC SEES THE CHILD'S OWN PATH AGAIN - an overlay, not a write.
    const after = await repl.run(read, "e2", {
      waitMs: 250,
      maxWaitMs: 30_000,
      wake: NEVER,
    });
    assertEquals(
      JSON.parse((after.value as Array<{ text?: string }>).map((b) => b.text ?? "").join("")),
      [Deno.env.get("PATH")],
      "the novel PATH outlived the exec",
    );
  } finally {
    await repl.close();
  }
});

// ── THE MODEL-FACING PATH: `repl_run({ pii })` THROUGH A REAL AgentWorker TURN ──────────────────────────────
//
// The unit tests above call `piiEnv` and `Repl` directly. This is the one that goes the way the AGENT goes:
// the tool's own arguments in, the tool's own result out.

Deno.test("pii: repl_sh takes name, create and pii the way repl_run does", async () => {
  const home = await scratchDir("loom-pii-sh-");
  const path = join(home, ".loom", "pii.json");
  assertEquals(addPii("CF_token", "abcdefgh12345678", path, true).code, 0);
  const { result } = await run([
    {
      tool: "repl_sh",
      args: {
        cmd: 'test -n "$LOOM_PI_CF_token" && echo seen:yes || echo seen:no',
        name: "shrepl",
        create: true,
        pii: ["CF_token"],
      },
    },
    // The same name without `create` reaches the repl the first call made, and names no value.
    { tool: "repl_sh", args: { cmd: "echo again:${LOOM_PI_CF_token:-none}", name: "shrepl" } },
    { tool: "repl_list", args: {} },
    { final: "done" },
  ], { rollout: { home } });
  const saw = agentSaw(result.transcript);
  assertStringIncludes(saw, "seen:yes", "the named value reached the command");
  assertStringIncludes(saw, "again:none", "and only the call that named it");
  assertStringIncludes(saw, "shrepl", "the named repl was created and is listed");
  assert(!saw.includes("abcdefgh12345678"), "the value itself never reaches the transcript");
});

Deno.test("pii: repl_run hands a named value to ANY repl, and a refusal is the tool result", async () => {
  const home = await scratchDir("loom-pii-turn-");
  const path = join(home, ".loom", "pii.json");
  assertEquals(addPii("CF_token", "abcdefgh12345678", path, true).code, 0);
  assertEquals(addPii("sin", "123-456-7890", path).code, 0);

  const { result } = await run([
    {
      tools: [
        // 1. THE DEFAULT REPL EXISTS (no `create`), and it can already READ THE LIST of names it may ask for.
        { name: "repl_run", args: { code: 'return Deno.env.get("LOOM_PI")' } },
        // 2. NAMING A VALUE IN A REPL THAT IS ALREADY RUNNING: it works - the value rides the exec, as
        // `LOOM_PI_<name>`.
        {
          name: "repl_run",
          args: {
            code: 'return "seen:" + (Deno.env.get("LOOM_PI_CF_token") ? "yes" : "no")',
            pii: ["CF_token"],
          },
        },
        // 3. A NEW REPL WITH THE NAME: the value is in the child, and not in the answer.
        {
          name: "repl_run",
          args: {
            code: 'return "seen:" + (Deno.env.get("LOOM_PI_CF_token") ? "yes" : "no")',
            name: "use",
            create: true,
            pii: ["CF_token"],
          },
        },
        // 4. A NAME THE PERSON DID NOT FLAG: refused, with the reason in the result.
        {
          name: "repl_run",
          args: { code: "return 2", name: "noflag", create: true, pii: ["sin"] },
        },
        // 5. A NAME NOTHING WAS REGISTERED UNDER.
        {
          name: "repl_run",
          args: { code: "return 3", name: "typo", create: true, pii: ["missing"] },
        },
      ],
    },
    { final: "done" },
  ], { rollout: { home } });

  const tools = (result.transcript as Array<{ role: string; content: Array<{ text?: string }> }>)
    .filter((m) => m.role === "tool")
    .map((m) => (m.content ?? []).map((b) => b.text ?? "").join(""));
  assertEquals(tools.length, 5, "one result per call: " + JSON.stringify(tools));
  assertEquals(tools[0].trim(), "CF_token", "LOOM_PI lists the one value the person flagged");
  assertStringIncludes(tools[1], "seen:yes");
  assert(!tools[1].includes("abcdefgh12345678"), "the VALUE was echoed back into the transcript");
  assertStringIncludes(tools[2], "seen:yes");
  assertStringIncludes(tools[3], "not marked as usable by the agent");
  assertStringIncludes(tools[4], "no value registered");
});

Deno.test("pii: an exec's environment is that exec's alone - two in flight do not cross, and it ends with the call", async () => {
  const dir = await scratchDir("loom-pii-scope-");
  const repl = new Repl({
    name: "scope",
    workdir: dir,
    logDir: dir,
    bridgeUrl: "http://127.0.0.1:1",
    token: "t",
    workerId: "w-1",
    attachmentLimits: TEST_LIMITS,
    onOutput: () => {},
    onPromotedMs: () => {},
  });
  const said = (v: unknown) =>
    (v as Array<{ text?: string }> | undefined)?.map((b) => b.text ?? "").join("") ?? "";
  // `get`, `has` AND `toObject` AGREE about the exec's own value: the overlay is on all three (`js_repl.ts`),
  // so a body that asks `has` first is not told there is nothing while `get` hands it a value.
  const read = 'return JSON.stringify([Deno.env.get("LOOM_PI_CF_token") ?? null, ' +
    'Deno.env.get("LOOM_PI_SILICONFLOW_API_KEY") ?? null, Deno.env.has("LOOM_PI_CF_token"), ' +
    'Object.keys(Deno.env.toObject()).includes("LOOM_PI_CF_token")])';
  try {
    // TWO EXECS AT ONCE, each naming a DIFFERENT value: the one that reads LAST (300 ms) must still see only
    // its own - a process-global `Deno.env` would have handed it the other's.
    const [a, b] = await Promise.all([
      repl.run("await new Promise((r) => setTimeout(r, 300)); " + read, "e1", {
        waitMs: 250,
        maxWaitMs: 30_000,
        wake: NEVER,
        env: { LOOM_PI_CF_token: "aaaaaaaaaaaaaaaa" },
      }),
      repl.run("await new Promise((r) => setTimeout(r, 50)); " + read, "e2", {
        waitMs: 250,
        maxWaitMs: 30_000,
        wake: NEVER,
        env: { LOOM_PI_SILICONFLOW_API_KEY: "bbbbbbbbbbbbbbbb" },
      }),
    ]);
    assertEquals(
      JSON.parse(said(a.value)),
      ["aaaaaaaaaaaaaaaa", null, true, true],
      "exec A saw B's value, or has/toObject disagreed with get",
    );
    assertEquals(
      JSON.parse(said(b.value)),
      [null, "bbbbbbbbbbbbbbbb", false, false],
      "exec B saw A's value",
    );
    // AND NOTHING OUTLIVES THE CALL: an exec that names no value sees neither.
    const c = await repl.run(read, "e3", {
      waitMs: 250,
      maxWaitMs: 30_000,
      wake: NEVER,
    });
    assertEquals(
      JSON.parse(said(c.value)),
      [null, null, false, false],
      "a value survived into an exec that named none",
    );
  } finally {
    await repl.close();
  }
});

removeScratchAtEnd();
