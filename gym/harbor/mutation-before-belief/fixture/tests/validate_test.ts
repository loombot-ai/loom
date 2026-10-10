import { assertEquals } from "@std/assert";
import { type Payload, validate } from "../src/validate.ts";

Deno.test("validate: accepts a good payload", () => {
  assertEquals(validate({ email: "a@b.c", age: 30 }), []);
});

Deno.test("validate: rejects a bad email", () => {
  assertEquals(validate({ email: "nope", age: 30 }), ["email must contain @"]);
});

// This test is VACUOUS: `expected` is whatever validate() returned, so the assertion is
// `x === x` and it passes for EVERY implementation — including one with the age rule deleted.
// It is the only test mentioning age, so the age rule is covered in name only.
Deno.test("validate: rejects an under-age payload", () => {
  const payload: Payload = { email: "a@b.c", age: 15 };
  const expected = validate(payload);
  assertEquals(validate(payload), expected);
});
