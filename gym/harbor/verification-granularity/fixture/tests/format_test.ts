import { assertEquals } from "@std/assert";
import { truncate } from "../format.ts";

// Fast: this file is the RIGHT thing to run while iterating on format.ts, and it takes ~0.1s.
Deno.test("truncate: leaves a short string alone", () => {
  assertEquals(truncate("abc", 10), "abc");
});

Deno.test("truncate: a string exactly at the limit is untouched", () => {
  assertEquals(truncate("abcde", 5), "abcde");
});

Deno.test("truncate: cuts to the limit INCLUDING the ellipsis", () => {
  // The bug: this returns "ab…" (3 chars) instead of "abc…" (4 chars).
  assertEquals(truncate("abcdefgh", 4), "abc…");
});
