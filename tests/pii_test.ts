// WHAT LEAVES THE MACHINE MASKED, unit for unit (`loom/pii.ts`, card t20261124-051901-6a51): the forms one
// literal becomes, the boundary that keeps a value INSIDE a longer number, idempotence, the two refusals
// `loom pii add` makes, and the attachment nothing touches. The DISPATCH POINT is its own file
// (`pii_dispatch_test.ts`): a real agent, and the message array its provider was actually handed.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { fromFileUrl, join } from "@std/path";
import {
  addPii,
  editPii,
  formsOf,
  piiAgentNames,
  type PiiEntry,
  piiEnv,
  piiForms,
  piiMask,
  piiRead,
  piiRows,
  redactText,
  redactTranscript,
  shapeOf,
  variantsOf,
} from "../loom/pii.ts";
import { Repl } from "../loom/repl/repl.ts";
import { run, TEST_LIMITS } from "./rollout_fixtures.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";
import { childEnv } from "./spawned.ts";
import { withEnvWindow } from "./fixtures/env_window.ts";

const HOME = await scratchDir("loom-pii-");
const entry = (name: string, literal: string, extra: string[] = []): PiiEntry => ({
  name,
  literal,
  extra,
});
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
  // A literal that is not a bare run of digits is taken as typed: one group, one form.
  assertEquals(formsOf(entry("passport", "AB1234567")), ["AB1234567"]);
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
  assertEquals(variantsOf("123.4567"), ["123.4567"], "a dot is PART of the value, not a separator");
  assertEquals(variantsOf("1234567"), ["1234567"], "7 has no grouping in the table");
  assertEquals(
    formsOf(entry("phone", "1234567890", ["+1 123 456 7890"])),
    ["1234567890", "123-456-7890", "123 456 7890", "+1 123 456 7890"],
    "an extra is a spelling, taken verbatim - and it is added by `formsOf`, not by `variantsOf`",
  );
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

Deno.test("pii: every text a message carries is masked, and no attachment is touched", () => {
  const forms = phone();
  const messages = [
    { role: "system", content: "never repeat 123-456-7890" },
    {
      role: "assistant",
      content: "on it",
      // The signature is a base64 blob that CONTAINS the flat form - and is replayed as it came, because a
      // mask inside it is a signature the provider refuses.
      reasoning: { text: "the value is 123-456-7890", signature: "c2ln1234567890bmF0dXJl" },
      tool_calls: [{
        id: "c1",
        type: "function",
        function: { name: "repl_run", arguments: '{"code":"cat /tmp/123-456-7890.txt"}' },
      }],
    },
    {
      role: "tool",
      name: "repl_run",
      tool_call_id: "c1",
      content: [
        { type: "text", text: "read 123-456-7890" },
        { type: "image", media_type: "image/png", data: "AAAABBBB", path: "/tmp/123-456-7890.png" },
      ],
      meta: { path: "/tmp/123-456-7890.txt", elapsed_ms: 3 },
    },
  ];
  const out = redactTranscript(messages, forms);
  assertEquals(out[0].content, "never repeat [[masked phone]]");
  assertEquals(out[1].reasoning.text, "the value is [[masked phone]]");
  assertEquals(out[1].reasoning.signature, "c2ln1234567890bmF0dXJl", "a signature is ciphertext");
  assertEquals(
    JSON.parse(out[1].tool_calls[0].function.arguments).code,
    "cat /tmp/[[masked phone]].txt",
    "an ARGUMENT is text like any other - and stays JSON",
  );
  assertEquals(out[2].content[0].text, "read [[masked phone]]");
  assertEquals(
    out[2].content[1],
    messages[2].content[1],
    "an attachment is out of scope: its path and its bytes are exactly what they were",
  );
  assertEquals(out[2].meta.path, "/tmp/[[masked phone]].txt");
  assertEquals(out[2].meta.elapsed_ms, 3);
  // The transcript is THIS MACHINE's record, so the array handed in is not rewritten.
  assertEquals(messages[0].content, "never repeat 123-456-7890");
});

Deno.test("pii: no list at all means the array is handed on unchanged", () => {
  const messages = [{ role: "user", content: "a 123-456-7890" }];
  assertEquals(piiMask(messages, join(HOME, "no-home")), messages);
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
  const redacted = redactTranscript(
    [{ role: "user", content: "order 1234 shipped, card 9999" }],
    piiForms(read),
  );
  assertEquals(redacted[0].content, "order 1234 shipped, card 9999");
});

Deno.test("pii: EVERY SPELLING is judged on its own length - no skeleton, no all-or-nothing switch", () => {
  // THE OWNER'S RULE (2026-12-20): whether a value is masked is not a question about the value - each
  // SPELLING of it is judged on its own length, and one reaching 8 characters is masked. There is no length
  // taken of the whole value and no switch that turns every spelling of a value off at once.
  //
  // TWO SEPARATOR SETS, AND THE ASSERTIONS BELOW PIN BOTH. THE SPELLINGS come from `variantsOf`, which strips
  // WHITESPACE AND `-` ONLY: a `!`, a `_`, a `@` or a `.` is PART OF THE VALUE, so this one has ONE spelling,
  // itself. THE COUNT (`formChars`) is the `#`s `shapeOf` shows, which drops `- . ( )` and whitespace as
  // well - punctuation a person types must not be read as length.
  const punctuation = entry("pw", "a!b@c#d$e%f^");
  assertEquals(
    formsOf(punctuation),
    ["a!b@c#d$e%f^"],
    "one group, so one spelling: the value itself",
  );
  assertEquals(
    redactText("the pw is a!b@c#d$e%f^ here", piiForms([punctuation])),
    "the pw is [[masked pw]] here",
    "the value as typed is masked",
  );
  assertEquals(
    redactText("and a.b.c.d.e.f is not", piiForms([punctuation])),
    "and a.b.c.d.e.f is not",
    "no dotted spelling is invented from a value that holds no separators",
  );

  // THE FLOOR IS ON THE SPELLING: eight characters as typed is masked, seven is not.
  assertEquals(formsOf(entry("pw", "a!b@c#d$")), ["a!b@c#d$"], "eight characters as typed");
  assertEquals(formsOf(entry("pw", "a!b@c#d")), [], "seven characters");

  // A SEVEN-DIGIT NUMBER IS NOT MASKED IN ANY SPELLING, and the count is WHAT THE SHAPE
  // SHOWS AS `#`: `-`, `.`, `(` `)` and the space are not length, so the punctuation a person types cannot
  // carry a short number over the floor. That is the whole of the 8: a short SIN must not be masked inside
  // the phone numbers and order ids around it.
  assertEquals(formsOf(entry("pw", "1234567")), [], "seven digits, masked nowhere");
  assertEquals(
    formsOf(entry("pw", "123-4567")),
    [],
    "seven counted - the typed spelling and its flat form both drop",
  );
  assertEquals(formsOf(entry("pw", "123.4567")), [], "typed with a dot, it is still seven");
  assertEquals(
    redactText(
      "call 123-4567 or 123.4567 now",
      piiForms([entry("a", "123-4567"), entry("b", "123.4567")]),
    ),
    "call 123-4567 or 123.4567 now",
    "nothing of a short number is masked, in any of its spellings",
  );
  // THE SHAPE IS WHERE THE SEPARATOR SET LIVES, and the count is its number of `#`s: `a!b@c#d$e%f^` has no
  // separator in it, so it counts 12, where `(123) 456-7890` shows `- . ( )` and the space as themselves.
  assertEquals(shapeOf("(123) 456-7890"), "(###) ###-####");
  assertEquals(shapeOf("a!b@c#d$e%f^"), "############");

  // AN ACCENT IS A CHARACTER LIKE ANY OTHER, and a value in another script is masked as typed.
  const accented = entry("pw", "pässwörd");
  assertEquals(formsOf(accented), ["pässwörd"], "no separators: the value is its own one form");
  assertEquals(
    redactText("the word is pässwörd here", piiForms([accented])),
    "the word is [[masked pw]] here",
    "a long enough value in another script is masked like any other",
  );
  assertEquals(piiRows([accented])[0].shapes, ["########"], "a shape is one `#` per character");
  assertEquals(formsOf(entry("pw", "pässwör")), [], "seven characters is short");

  // THE PHONE: a dash and a space do not count, so ten digits is ten - the typed value, the flat form and the
  // two grouped spellings, which is THREE forms when the value is typed with one kind of separator.
  assertEquals(
    formsOf(entry("phone", "123-456-7890")),
    ["123-456-7890", "1234567890", "123 456 7890"],
    "typed, flat, and the space-joined grouping",
  );
  assertEquals(
    formsOf(entry("phone", "123-456 7890")).length,
    4,
    "a value typed with TWO kinds of separator carries that spelling too",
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
Deno.test("pii add: a short value's extra is NOT a form either - the value is masked in no spelling", () => {
  const path = join(HOME, "short-extra", ".loom", "pii.json");
  assertEquals(addPii("pw", "1234", path, ["12 34"]).code, 0);
  const read = piiRead(path);
  assertEquals(formsOf(read[0]), []);
  assertEquals(piiForms(read), []);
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
  assertEquals(formsOf(piiRead(path)[0]), [], "three characters is under MIN_FORM_CHARS");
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
  const r = editPii("sin", "sin-bc", "", path);
  assertEquals(r.code, 0);
  assertEquals(
    piiRead(path),
    [entry("sin-bc", "123456789")],
    "the value travels, the name does not",
  );
  const forms = piiForms(piiRead(path));
  assertEquals(redactText("id 123-456-789", forms), "id [[masked sin-bc]]");
  // AND WHAT A RENAME MUST NOT DO: leave the old marker standing.
  assert(!r.out.join("\n").includes("[[masked sin]]"), "printed: " + r.out.join("\n"));
  assertStringIncludes(r.out.join("\n"), "[[masked sin-bc]]");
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

Deno.test("pii add: extra is the escape hatch, taken verbatim", () => {
  const path = join(HOME, "extra", ".loom", "pii.json");
  assertEquals(addPii("phone", "1234567890", path, ["+1 123 456 7890"]).code, 0);
  assertEquals(piiRead(path), [entry("phone", "1234567890", ["+1 123 456 7890"])]);
  const forms = piiForms(piiRead(path));
  assertEquals(
    redactText("call +1 123 456 7890 now", forms),
    "call [[masked phone]] now",
    "a form nobody enumerated is a form this replaces",
  );
});

Deno.test("pii: an `extra` is NEVER dropped - the generated list is bounded at six, not capped", () => {
  // REVIEW OF #60/#63: NOTHING IS CAPPED, because `variantsOf` is bounded BY CONSTRUCTION - the typed value,
  // its flat form, and at most the two groupings `GROUPING` holds, joined with the two joins in `JOINS` =
  // SIX. A 9-digit run typed FLAT makes five spellings; the same run typed with a separator makes six,
  // which is the most any value can make. All of them, and every `extra` beside them, are forms.
  const nine = entry("sin", "123456789", ["123/456/789"]);
  const forms = formsOf(nine);
  assertEquals(
    forms,
    [
      "123456789",
      "123-456-789",
      "123 456 789",
      "123-45-6789",
      "123 45 6789",
      "123/456/789",
    ],
    "the five generated spellings AND the extra",
  );
  assertEquals(
    redactText("id 123/456/789 here", piiForms([nine])),
    "id [[masked sin]] here",
    "the extra replaces like any other form",
  );
  // THREE EXTRAS BESIDE FIVE GENERATED SPELLINGS: nothing is dropped, from either side.
  assertEquals(
    formsOf(entry("sin", "123456789", ["111 222 333", "444 555 666", "777 888 999"])).length,
    8,
    "five generated plus three extras",
  );
  // THE FULLEST CASE THERE IS: a 9-digit run typed WITH a separator makes SIX generated spellings, and its
  // extra is a seventh form beside them. Typed flat, the same run makes five.
  const full = entry("sin", "123-456789", ["123/456/789"]);
  assertEquals(variantsOf("123-456789").length, 6, "the most spellings `variantsOf` can make");
  assertEquals(variantsOf("123456789").length, 5, "typed flat: five");
  assertEquals(
    formsOf(full),
    [
      "123-456789",
      "123456789",
      "123-456-789",
      "123 456 789",
      "123-45-6789",
      "123 45 6789",
      "123/456/789",
    ],
    "every one of the six generated spellings and the extra",
  );
  assertEquals(
    redactText("id 123/456/789 here", piiForms([full])),
    "id [[masked sin]] here",
  );
  // AN EXTRA IS JUDGED BY `formChars` LIKE THE REST: three characters is not a form, in any spelling.
  assertEquals(
    formsOf(entry("pw", "1234", ["12 34"])),
    [],
    "a short extra adds nothing to a short value",
  );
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

// ── THE `agent` FLAG, AND THE ENVIRONMENT A REPL IS GIVEN FROM IT ────────────────────────────────────────────

Deno.test("pii: the agent flag is stored, listed, and survives an edit that leaves it alone", async () => {
  const dir = await scratchDir("loom-pii-flag-");
  const path = join(dir, "pii.json");
  assertEquals(addPii("cf", "abcdefgh12345678", path, [], true).code, 0);
  assertEquals(addPii("nid", "123-456-7890", path).code, 0);
  const entries = piiRead(path);
  assertEquals(entries.find((e) => e.name === "cf")?.agent, true);
  assertEquals(entries.find((e) => e.name === "nid")?.agent, undefined);
  assertEquals(piiRows(entries).map((r) => [r.name, r.agent]), [["cf", true], ["nid", false]]);
  // A rename with no `agent` argument keeps the flag: an edit is not an un-flag.
  assertEquals(editPii("cf", "cf2", "", path).code, 0);
  assertEquals(piiRead(path).find((e) => e.name === "cf2")?.agent, true);
  // And `false` clears it.
  assertEquals(editPii("cf2", "cf2", "", path, [], false).code, 0);
  assertEquals(piiRead(path).find((e) => e.name === "cf2")?.agent, undefined);
});

Deno.test("pii: a value reaches a repl's environment only when its agent flag is on", async () => {
  const dir = await scratchDir("loom-pii-env-");
  const path = join(dir, "pii.json");
  assertEquals(addPii("CF_token", "abcdefgh12345678", path, [], true).code, 0);
  assertEquals(addPii("sin", "123-456-7890", path).code, 0);
  assertEquals(addPii("Some-ID", "123456789012", path, [], true).code, 0);

  const ok = piiEnv(["CF_token"], path);
  assertEquals(ok.refused, undefined);
  assertEquals(ok.vars, { CF_token: "abcdefgh12345678" });

  // NOT FLAGGED: the person who stored it did not say the agent may use it.
  assertStringIncludes(String(piiEnv(["sin"], path).refused), "not marked as usable by the agent");
  assertEquals(piiEnv(["sin"], path).vars, {});
  // UNKNOWN: a typo is not an empty variable.
  assertStringIncludes(String(piiEnv(["missing"], path).refused), "no value registered");
  // NOT A SHELL VARIABLE NAME: `$Some-ID` in sh is not a variable. Never renamed to fit.
  assertStringIncludes(String(piiEnv(["Some-ID"], path).refused), "not a shell variable name");
  // THE LIST THE AGENT READS BEFORE ASKING: only the flagged ones, never the value.
  assertEquals(piiAgentNames(path), ["CF_token", "Some-ID"]);
  // A NAME THAT WOULD OVERWRITE THE CHILD'S OWN ENVIRONMENT is refused where the environment is built
  // (`loom/repl/proc.ts`), and the message says which variable it was.
  assertEquals(addPii("PATH", "abcdefgh12345678", path, [], true).code, 0);
  assertEquals(piiEnv(["PATH"], path).vars, { PATH: "abcdefgh12345678" });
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
    // named arrives with the EXEC instead (`js_repl.ts` `case "exec"`), which is the one door through it.
    const ran = await repl.run(
      'const sh1 = await sh("echo $ANTHROPIC_API_KEY"); ' +
        'return JSON.stringify([Deno.env.get("ANTHROPIC_API_KEY"), sh1.stdout.trim(), ' +
        'Deno.env.get("PII_KEYS")]);',
      "e1",
      {
        waitMs: 250,
        maxWaitMs: 30_000,
        wake: () => false,
        env: { ANTHROPIC_API_KEY: "sk-abcdefgh12345678", PII_KEYS: "ANTHROPIC_API_KEY" },
      },
    );
    // THE THREE HALVES SEPARATELY: the body's own env, the shell's env, and the list - a single substring
    // over the whole JSON would pass on the body alone with `sh` broken.
    const said = (v: unknown) =>
      (v as Array<{ text?: string }> | undefined)?.map((b) => b.text ?? "").join("") ?? "";
    const [body, shOut, list] = JSON.parse(said(ran.value)) as [unknown, unknown, unknown];
    assertEquals(body, "sk-abcdefgh12345678", "Deno.env.get in the body");
    assertEquals(shOut, "sk-abcdefgh12345678", "the same name from sh's own environment");
    assertEquals(list, "ANTHROPIC_API_KEY", "PII_KEYS names what the agent may ask for");
  } finally {
    await repl.close();
  }
});

Deno.test("pii: a repl child does NOT inherit the harness's PII_KEYS - the exec's own arrives", async () => {
  // THE HARNESS'S LIST IS NOT THIS REPL'S LIST. `PII_KEYS` is delivered PER EXEC (`worker/agent.ts`
  // `#piiEnvForExec`), so a child that booted with a copy inherited from whatever started the harness - a loom
  // session's own environment carries one - would (a) answer `Deno.env.get("PII_KEYS")` with ANOTHER
  // machine's list and (b) have every exec's `PII_KEYS` REFUSED in the child (`js_repl.ts` `BOOT_ENV`: a name
  // the child booted with cannot be replaced), so the list the agent reads could never be the current one.
  //
  // MEASURED 2026-12-20: exactly that left this file's exec-environment test and the `repl_run({ pii })` one
  // RED ON MAIN when `deno task test` ran inside a loom session - the child had booted with the session's
  // `PII_KEYS`, so the harness's own fix is `loom/repl/proc.ts` `HARNESS_DELIVERED`, pinned here.
  await withEnvWindow(["PII_KEYS"], async () => {
    Deno.env.set("PII_KEYS", "SOMEONE_ELSES_LIST");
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
    const read = 'return JSON.stringify([Deno.env.get("PII_KEYS") ?? null])';
    try {
      // THE EXEC'S OWN LIST REACHES THE BODY: not refused as a name the child booted with.
      const named = await repl.run(read, "e1", {
        waitMs: 250,
        maxWaitMs: 30_000,
        wake: () => false,
        env: { PII_KEYS: "CF_token" },
      });
      assertEquals(
        JSON.parse(said(named.value)),
        ["CF_token"],
        "the exec's PII_KEYS did not arrive: " + String(named.error ?? ""),
      );
      // AND NOTHING OF THE HARNESS'S LIST IS IN THE CHILD: an exec that names no environment reads none.
      const bare = await repl.run(read, "e2", {
        waitMs: 250,
        maxWaitMs: 30_000,
        wake: () => false,
      });
      assertEquals(
        JSON.parse(said(bare.value)),
        [null],
        "the child inherited the harness's PII_KEYS",
      );
    } finally {
      await repl.close();
    }
  });
});
Deno.test("pii: a name the repl's own environment already has is refused, not overwritten", async () => {
  const dir = await scratchDir("loom-pii-clash-");
  const repl = new Repl({
    name: "clash",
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
    // `PATH` is in the environment the child BOOTED with (`js_repl.ts` BOOT_ENV), so this exec is refused
    // and the body never runs.
    const ran = await repl.run('return "ran:" + Deno.env.get("PATH")', "e1", {
      waitMs: 250,
      maxWaitMs: 30_000,
      wake: () => false,
      env: { PATH: "/nowhere" },
    });
    assertStringIncludes(String(ran.error), "already a variable of the repl's own environment");
    assertEquals(ran.value, undefined, "the body ran despite the refusal");
  } finally {
    await repl.close();
  }
});

// ── THE MODEL-FACING PATH: `repl_run({ pii })` THROUGH A REAL AgentWorker TURN ──────────────────────────────
//
// The unit tests above call `piiEnv` and `Repl` directly. This is the one that goes the way the AGENT goes:
// the tool's own arguments in, the tool's own result out.

Deno.test("pii: repl_run hands a named value to ANY repl, and a refusal is the tool result", async () => {
  const home = await scratchDir("loom-pii-turn-");
  const path = join(home, ".loom", "pii.json");
  assertEquals(addPii("CF_token", "abcdefgh12345678", path, [], true).code, 0);
  assertEquals(addPii("sin", "123-456-7890", path).code, 0);

  const { result } = await run([
    {
      tools: [
        // 1. THE DEFAULT REPL EXISTS (no `create`), and it can already READ THE LIST of names it may ask for.
        { name: "repl_run", args: { code: 'return Deno.env.get("PII_KEYS")' } },
        // 2. NAMING A VALUE IN A REPL THAT IS ALREADY RUNNING: it works - the value rides the exec.
        {
          name: "repl_run",
          args: {
            code: 'return "seen:" + (Deno.env.get("CF_token") ? "yes" : "no")',
            pii: ["CF_token"],
          },
        },
        // 3. A NEW REPL WITH THE NAME: the value is in the child, and not in the answer.
        {
          name: "repl_run",
          args: {
            code: 'return "seen:" + (Deno.env.get("CF_token") ? "yes" : "no")',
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
  assertEquals(tools[0].trim(), "CF_token", "PII_KEYS lists the one value the person flagged");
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
  const read = 'return JSON.stringify([Deno.env.get("CF_token") ?? null, ' +
    'Deno.env.get("SILICONFLOW_API_KEY") ?? null, Deno.env.has("CF_token"), ' +
    'Object.keys(Deno.env.toObject()).includes("CF_token")])';
  try {
    // TWO EXECS AT ONCE, each naming a DIFFERENT value: the one that reads LAST (300 ms) must still see only
    // its own - a process-global `Deno.env` would have handed it the other's.
    const [a, b] = await Promise.all([
      repl.run("await new Promise((r) => setTimeout(r, 300)); " + read, "e1", {
        waitMs: 250,
        maxWaitMs: 30_000,
        wake: () => false,
        env: { CF_token: "aaaaaaaaaaaaaaaa" },
      }),
      repl.run("await new Promise((r) => setTimeout(r, 50)); " + read, "e2", {
        waitMs: 250,
        maxWaitMs: 30_000,
        wake: () => false,
        env: { SILICONFLOW_API_KEY: "bbbbbbbbbbbbbbbb" },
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
    const c = await repl.run(read, "e3", { waitMs: 250, maxWaitMs: 30_000, wake: () => false });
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
